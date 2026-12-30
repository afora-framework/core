import { checkAggregate, typeOfAggregate } from "./aggregate";
import { checkEncryptedOrder, checkEncryptedWhere } from "./encrypted";
import { fieldsOfDecl } from "./graph";
import { numericChangeKeysOf } from "./increment";
import { isDeclaredJson } from "./json-where";
import type { ManyKind } from "./many-kinds";
import type { Field } from "./model";
import { scopeOfRepository } from "./repository-scope";
import type { Decl, issue, Scope } from "./scope";
import { queryAt, typeOfSearch } from "./search";
import { isObject } from "./spec/field";
import type { StepNames } from "./step-scope";
import {
	type Expected,
	expectedOf,
	fieldOf,
	fieldsOfInput,
	inputFieldsOf,
	itemOf,
	joinedTypes,
	listOfType,
	type Missing,
	maybeType,
	mayHaveMember,
	mayLack,
	misfitOf,
	nameOfType,
	objectOfTypes,
	presentType,
	recordOf,
	type StepType,
	shapesOf,
	typeAt,
	typeOfLiteral,
	typeOfName,
	typeOfSpec,
	UNKNOWN,
} from "./step-types";
import { isComputedValue, isLiteralEscape, parseReference } from "./use-case";
import { instanceFieldsOf, isViewValue, sourceOf } from "./views";
import {
	checkOperators,
	conditionsIn,
	holdsScalar,
	jsonInputOf,
	referencesIn,
} from "./where-operators";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
type Fields = Readonly<Record<string, Field>>;

/** What the check of a step gives to that of the types in it. */
interface StepTypesContext {
	readonly scope: Scope;
	/** The names in scope at the step, with what its `when` finds to exist. */
	readonly names: StepNames;
	/** The types of `$input`, `$context`, `$env`, `$delivery` and `$now`. */
	readonly roots: ReadonlyMap<string, StepType>;
	/** What the use case returns. */
	readonly response: StepType;
	readonly dependencies: ReadonlyMap<string, Decl>;
	readonly fail: (
		code: string,
		message: string,
		at: Path,
		meant?: Parameters<typeof issue>[3],
	) => void;
	/** Told a condition that is valid and may not be the one its author meant. */
	readonly warn?: (message: string, at: Path) => void;
}

const string = typeOfName("string");
const number = typeOfName("number");
const integer = typeOfName("integer");
const boolean = typeOfName("boolean");
const maybe = (type: StepType): Expected => ({ types: [type], optional: true });

/** What an ordering operator compares and `concat` joins; a value that is missing gives `false`, or no text. */
const ORDERED: Expected = {
	types: [string, number],
	optional: true,
	nullable: true,
};
const ORDERING: ReadonlySet<unknown> = new Set([
	"lt",
	"lte",
	"gt",
	"gte",
	"concat",
]);

/** The types of the values every use case may read. */
export function rootTypesOf(
	input: Fields | undefined,
	context: Fields | undefined,
	dependencies: ReadonlyMap<string, Decl>,
	flags?: Fields,
): ReadonlyMap<string, StepType> {
	const environments = [...dependencies].flatMap(([name, decl]) =>
		decl?.kind === "environment"
			? [[name, objectOfTypes(fieldsOfDecl(decl) ?? {})] as const]
			: [],
	);
	return new Map<string, StepType>([
		["input", input ? objectOfTypes(input) : UNKNOWN],
		["context", context ? objectOfTypes(context) : UNKNOWN],
		["env", objectOfTypes(Object.fromEntries(environments))],
		["delivery", objectOfTypes({ id: string, attempt: integer }, true)],
		["now", string],
		...(flags ? [["flags", objectOfTypes(flags)] as const] : []),
	]);
}

/** The entity the repository dependency `name` holds. */
function entityOf(
	name: unknown,
	{ dependencies, scope }: StepTypesContext,
): Decl | undefined {
	const repository =
		typeof name === "string" ? dependencies.get(name) : undefined;
	const entity =
		repository?.kind === "repository"
			? scope.decls.get(String(repository.spec.entity))
			: undefined;
	return entity?.kind === "entity" ? entity : undefined;
}

/** The type `text` leads to, or what of it names nothing; `UNKNOWN` when its root is not in scope. */
export function typeOfReference(
	text: string,
	{ names, roots, scope }: Pick<StepTypesContext, "names" | "roots" | "scope">,
): StepType | Missing {
	const parsed = parseReference(text);
	if (parsed === undefined) return UNKNOWN;
	const { root, path } = parsed;
	const type = names.get(root) ?? roots.get(root);
	return type === undefined
		? UNKNOWN
		: typeAt(type, path, scope, (depth) =>
				names.isPresent(`$${[root, ...path.slice(0, depth)].join(".")}`),
			);
}

/** The type of the value of `text`, which `UNKNOWN` stands for when it names nothing: that is told on its own. */
export function typeOfValueAt(
	text: unknown,
	context: Pick<StepTypesContext, "names" | "roots" | "scope">,
): StepType {
	if (typeof text !== "string") return UNKNOWN;
	const type = typeOfReference(text, context);
	return "missing" in type ? UNKNOWN : type;
}

/** The type of an operand of an expression. */
function typeOfOperand(operand: unknown, context: StepTypesContext): StepType {
	if (typeof operand === "string" && operand.startsWith("$")) {
		return typeOfValueAt(operand, context);
	}
	const value =
		isObject(operand) && isLiteralEscape(operand) ? operand.literal : operand;
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return typeOfLiteral(value);
	}
	if (value === null) return { ...UNKNOWN, optional: true, clearable: true };
	return value === operand && isObject(operand)
		? typeOfExpression(operand, context)
		: UNKNOWN;
}

/** The type of what `expression` gives: a boolean for every operator but `coalesce` and `concat`. */
function typeOfExpression(
	expression: Json,
	context: StepTypesContext,
): StepType {
	return joinedTypes(typesOfExpression(expression, context), context.scope);
}

/** The types of the values `expression` may give: more than one for `coalesce` only. */
function typesOfExpression(
	expression: Json,
	context: StepTypesContext,
): readonly StepType[] {
	const { coalesce, concat } = expression;
	const operands = Array.isArray(coalesce) ? coalesce : concat;
	if (!Array.isArray(operands)) return [boolean];
	const types = operands.map((operand) => typeOfOperand(operand, context));
	const { scope } = context;
	if (operands === concat) {
		const joins = types.every((type) => {
			const shapes = shapesOf({ types: [type] }, scope);
			// What is not known to give no text is taken to give one.
			return (
				shapes === undefined ||
				(!mayLack(type, scope) &&
					!type.clearable &&
					shapes.every(
						(shape) => shape.kind === "scalar" && shape.type !== "boolean",
					))
			);
		});
		return [joins ? string : maybeType(string)];
	}
	// The first that is there: those after one that always is are never read.
	const always = types.findIndex(
		(type) => !mayLack(type, scope) && !type.clearable,
	);
	const read = always < 0 ? types : types.slice(0, always + 1);
	const last = read.at(-1);
	// An operand of a type not known may be the one that is there.
	return last === undefined ||
		read.some((type) => shapesOf({ types: [type] }, scope) === undefined)
		? [UNKNOWN]
		: [...read.slice(0, -1).map(presentType), last];
}

/** Checks an operand that an expression orders or joins; `at` ends in the operator and the index. */
export function checkOrdered(
	operand: unknown,
	at: Path,
	context: StepTypesContext,
): void {
	// What another expression gives is compared as it comes.
	if (!ORDERING.has(at.at(-2)) || typeof operand === "object") return;
	checkFit(operand, ORDERED, at, context);
}

/**
 * Checks that `value`, at `at` of the step, is one `expected` takes, as
 * TypeScript checks the steps under `strictSteps`: a mapping key by key, a
 * list item by item. What is not known is not told.
 */
function checkFit(
	value: unknown,
	expected: Expected,
	at: Path,
	context: StepTypesContext,
): void {
	const { scope, fail } = context;
	const shapes = shapesOf(expected, scope);
	if (shapes === undefined) return;
	const wrong = (what: string, reason: string, path = at): void =>
		fail("type_mismatch", `${what} does not fit here: ${reason}.`, path);
	const taken = expected.types.map(nameOfType).join(" or ");
	const fits = (type: StepType, what: string, path = at): void => {
		const reason = misfitOf(type, { ...expected, reference: true }, scope);
		if (reason !== undefined) wrong(what, reason, path);
	};
	if (typeof value === "string" && value.startsWith("$")) {
		fits(typeOfValueAt(value, context), `"${value}"`);
		return;
	}
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		if (misfitOf(typeOfLiteral(value), expected, scope) !== undefined) {
			wrong(JSON.stringify(value), `${taken} is taken`);
		}
		return;
	}
	if (value === null) {
		if (expected.nullable !== true && expected.parsed !== true) {
			wrong("null", `${taken} is taken`);
		}
		return;
	}
	if (Array.isArray(value)) {
		const items = expected.types.filter((type) => type.list).map(itemOf);
		if (items.length === 0) {
			wrong("A list", `${taken} is taken`);
			return;
		}
		const [first] = items as [StepType];
		const item = { ...expectedOf(first, scope), types: items };
		for (const [index, one] of value.entries()) {
			checkFit(
				one,
				{ ...item, parsed: expected.parsed },
				[...at, index],
				context,
			);
		}
		return;
	}
	if (!isObject(value) || isLiteralEscape(value)) return;
	if (isComputedValue(value)) {
		for (const type of typesOfExpression(value.expr, context)) {
			const reason = misfitOf(type, expected, scope);
			if (reason === undefined) continue;
			wrong("What it computes", reason);
			return;
		}
		return;
	}
	if (isViewValue(value, scope)) {
		const { view, of } = value;
		if (typeof of !== "string") return;
		const source = typeOfValueAt(of, context);
		const seen = typeOfName(view);
		if (mayLack(source, scope) && expected.optional !== true) {
			wrong(`"${of}"`, "it may be missing: ensure it exists first", [
				...at,
				"of",
			]);
			return;
		}
		fits(source.list ? listOfType(seen) : seen, `The view "${view}"`);
		const viewed = sourceOf(scope.decls.get(view)?.view ?? {}, scope);
		if (viewed === undefined) return;
		const reason = misfitOf(
			presentType(source.list ? itemOf(source) : source),
			{ types: [viewed] },
			scope,
		);
		if (reason !== undefined) wrong(`"${of}"`, reason, [...at, "of"]);
		return;
	}
	const objects = shapes.filter((shape) => shape.kind === "object");
	// The last tells what may be left out, where there is more than one.
	const object = objects.at(-1);
	if (object === undefined || expected.instance === true) {
		wrong("An object", `${taken} is taken`);
		return;
	}
	const fields = inputFieldsOf(object);
	const among = Object.keys(fields);
	for (const [key, one] of Object.entries(value)) {
		const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
		if (field === undefined) {
			fail("unknown_key", `"${key}" is not a key of ${taken}.`, [...at, key], {
				name: key,
				among,
			});
			continue;
		}
		checkFit(
			one,
			{ ...expectedOf(field, scope), parsed: expected.parsed },
			[...at, key],
			context,
		);
	}
	const missing = among.filter(
		(key) =>
			!Object.hasOwn(value, key) &&
			!expectedOf(fields[key] as Field, scope).optional,
	);
	if (missing.length > 0) {
		wrong(
			"The object",
			`it has no ${missing.map((key) => `"${key}"`).join(", ")}`,
		);
	}
}

/** What a query takes for a value of `field`: an entity may be given by its id. */
function queryTypesOf(field: StepType, scope: Scope): readonly StepType[] {
	const item = field.list ? itemOf(field) : field;
	const held = recordOf(item, scope);
	if (held?.kind !== "entity") return [field];
	const id = fieldOf(held, "id");
	return [field, field.list ? listOfType(id) : id];
}

/** Tells of `value`, a whole condition of a query, when it is one `json`. */
function checkWholeWhere(
	value: unknown,
	at: Path,
	context: StepTypesContext,
): void {
	if (!isDeclaredJson(value, context)) return;
	context.warn?.(
		`"${value}" is json and is taken as it is, so whoever gives it chooses the keys and the operators of the query, and every row they reach. Write the conditions out, each with a value of its own type.`,
		at,
	);
}

/**
 * Checks that `value`, compared with `key`, is no `json` of the input, which
 * may be an object. One that comes from elsewhere, or in the list of an `in`,
 * is told as a warning.
 */
function checkComparable(
	value: unknown,
	key: string,
	entity: Decl,
	at: Path,
	context: StepTypesContext,
): void {
	const { scope, roots, fail } = context;
	const input = roots.get("input");
	const given = jsonInputOf(value, { entity, key, scope, input });
	if (given === undefined) {
		if (!holdsScalar(entity, key, scope)) return;
		const among =
			isObject(value) && Object.keys(value).join() === "in" ? value.in : value;
		const json = (Array.isArray(among) ? among : [among])
			.flatMap(referencesIn)
			.find((text) => isDeclaredJson(text, context));
		if (json === undefined) return;
		context.warn?.(
			among === value
				? `"${json}" is json, which may hold an object, and "${key}" is compared with a value: the step fails when it is one. Declare it with the type of "${key}".`
				: `"${json}" is json, and the "in" of "${key}" takes a list of its values: the step fails with anything else. Declare it as a list of the type of "${key}".`,
			at,
		);
		return;
	}
	fail(
		"type_mismatch",
		`"${given}" does not fit here: it is json, which may hold an object, and "${key}" is compared with a value. Declare it in the input with the type of "${key}".`,
		at,
	);
}

/** Whether `value`, given for `key` in a `where`, is an operator, which is then checked. */
const isOperator = (
	value: unknown,
	key: string,
	entity: Decl,
	repository: Decl | undefined,
	at: Path,
	equalityOnly: boolean,
	context: StepTypesContext,
): boolean =>
	checkOperators(value, {
		repository,
		entity,
		key,
		at: [...at, key],
		scope: context.scope,
		equalityOnly,
		fail: context.fail,
		checkBound: (bound, type, path) => {
			checkFit(bound, maybe(type), path, context);
			checkComparable(bound, key, entity, path, context);
		},
		checkValue: (given, path) => {
			checkEquality(given, key, entity, path, false, context);
			checkComparable(given, key, entity, path, context);
		},
	});

/** Checks `value`, what a `where` holds for `key`: equal, or `{ in }`. */
function checkEquality(
	value: unknown,
	key: string,
	entity: Decl,
	at: Path,
	written: boolean,
	context: StepTypesContext,
): void {
	const field = instanceFieldsOf(entity)[key] as Field;
	const types = queryTypesOf(fieldOf(entity, key), context.scope);
	const among =
		isObject(value) && Object.keys(value).join() === "in"
			? value.in
			: undefined;
	if (among !== undefined) {
		if (field.list) return;
		checkFit(among, { types: types.map(listOfType) }, [...at, "in"], context);
		return;
	}
	checkFit(
		value,
		{ types, optional: true, nullable: written || field.clearable === true },
		at,
		context,
	);
}

/** Checks the values `where` holds by key: each equal, `{ in }` or an operator. */
function checkWhere(
	where: unknown,
	entity: Decl,
	repository: Decl | undefined,
	at: Path,
	written: boolean,
	context: StepTypesContext,
): void {
	checkWholeWhere(where, at, context);
	if (!isObject(where) || isLiteralEscape(where)) return;
	checkEncryptedWhere(where, entity, at, context.fail);
	const known = Object.keys(instanceFieldsOf(entity));
	for (const { conditions, path } of conditionsIn(where, known)) {
		const here = [...at, ...path];
		for (const [key, value] of Object.entries(conditions)) {
			if (!known.includes(key)) continue;
			if (isOperator(value, key, entity, repository, here, written, context))
				continue;
			checkEquality(value, key, entity, [...here, key], written, context);
			checkComparable(value, key, entity, [...here, key], context);
		}
	}
}

const QUERY: Readonly<Record<string, StepType>> = {
	limit: number,
	offset: number,
	withDeleted: boolean,
	withExpired: boolean,
	after: string,
	orderBy: listOfType(typeOfName("json")),
};
const QUERY_TYPE = objectOfTypes(
	Object.fromEntries(
		Object.entries({ ...QUERY, where: typeOfName("json") }).map(
			([key, type]) => [key, maybeType(type)],
		),
	),
);
const KEYED = /^find(?:Many)?By([A-Z].*)$/;

/** The key of `entity` that `findBy<Key>` and `findManyBy<Key>` read by. */
function keyOfRead(action: string, entity: Decl): string | undefined {
	const name = KEYED.exec(action)?.[1];
	return name === undefined
		? undefined
		: Object.keys(instanceFieldsOf(entity)).find(
				(key) => key.charAt(0).toUpperCase() + key.slice(1) === name,
			);
}

function checkRead(step: Json, context: StepTypesContext): StepType {
	const { scope } = context;
	const [repository = "", action = ""] = String(step.find).split(".");
	const entity = entityOf(repository, context);
	const first = Array.isArray(step.args)
		? step.args[queryAt(action)]
		: undefined;
	const at = ["args", queryAt(action)];
	if (entity !== undefined) checkWholeWhere(step.args, ["args"], context);
	if (entity !== undefined && first !== undefined) {
		const key = keyOfRead(action, entity);
		if (key !== undefined) {
			const field = fieldOf(entity, key);
			const { optional, nullable } = expectedOf(field, scope);
			const types = queryTypesOf(field, scope);
			checkFit(
				first,
				action.startsWith("findBy") ? { types } : { types, optional, nullable },
				at,
				context,
			);
			checkComparable(first, key, entity, at, context);
		} else if (typeof first === "string") {
			checkWholeWhere(first, at, context);
			// A text that is no reference is told with the query.
			if (first.startsWith("$"))
				checkFit(first, maybe(QUERY_TYPE), at, context);
		} else if (isObject(first)) {
			for (const [option, value] of Object.entries(first)) {
				const type = Object.hasOwn(QUERY, option) ? QUERY[option] : undefined;
				if (type && typeof value === "string" && value.startsWith("$")) {
					checkFit(value, maybe(type), [...at, option], context);
				}
			}
			checkEncryptedOrder(
				first.orderBy,
				entity,
				[...at, "orderBy"],
				context.fail,
			);
			checkWhere(
				first.where,
				entity,
				context.dependencies.get(repository),
				[...at, "where"],
				false,
				context,
			);
		}
	}
	if (action === "search" && Array.isArray(step.args)) {
		checkFit(step.args[0], { types: [string] }, ["args", 0], context);
	}
	if (action === "aggregate" && entity !== undefined) {
		checkAggregate(first, { entity, scope, at, fail: context.fail });
	}
	for (const [name, options] of Object.entries(
		isObject(step.include) ? step.include : {},
	)) {
		const child = entityOf(name, context);
		if (child === undefined || !isObject(options)) continue;
		checkWholeWhere(options.where, ["include", name, "where"], context);
		checkEncryptedOrder(
			options.orderBy,
			child,
			["include", name, "orderBy"],
			context.fail,
		);
		if (!isObject(options.where) || isLiteralEscape(options.where)) continue;
		checkEncryptedWhere(
			options.where,
			child,
			["include", name, "where"],
			context.fail,
		);
		const known = Object.keys(instanceFieldsOf(child));
		for (const { conditions, path } of conditionsIn(options.where, known)) {
			const here = ["include", name, "where", ...path];
			for (const [key, value] of Object.entries(conditions)) {
				const repository = context.dependencies.get(name);
				if (isOperator(value, key, child, repository, here, false, context))
					continue;
				checkComparable(value, key, child, [...here, key], context);
			}
		}
	}
	return typeOfRead(step, action, entity, context);
}

/** What the read `action` gives, with the children its `include` loads. */
function typeOfRead(
	step: Json,
	action: string,
	entity: Decl | undefined,
	context: StepTypesContext,
): StepType {
	if (action === "exists") return boolean;
	if (action === "count") return integer;
	if (action === "aggregate") {
		const query = Array.isArray(step.args) ? step.args[0] : undefined;
		return typeOfAggregate(query, entity, context.scope);
	}
	if (action === "explain") {
		return objectOfTypes({
			access: {
				kind: "enum",
				values: ["id", "unique", "index", "scan"],
				optional: false,
			},
			index: maybeType(string),
			branches: maybeType(listOfType(typeOfName("json"))),
		});
	}
	const read = entity === undefined ? UNKNOWN : typeOfName(entity.name);
	const item = isObject(step.include)
		? objectOfTypes({
				entity: read,
				...Object.fromEntries(
					Object.entries(step.include).map(([name, options]) => {
						const child = entityOf(name, context);
						if (isObject(options) && options.give !== undefined) {
							// Without "by": a sum of no child may have no value.
							const rows = typeOfAggregate(
								{ give: options.give },
								child,
								context.scope,
							);
							const { list: _, ...row } = rows;
							return [name, row];
						}
						return [
							name,
							isObject(options) && options.count === true
								? integer
								: listOfType(child ? typeOfName(child.name) : UNKNOWN),
						];
					}),
				),
			})
		: read;
	if (action === "search") {
		return typeOfSearch(read, entity ? fieldOf(entity, "id") : UNKNOWN);
	}
	const items = listOfType(item);
	if (action.startsWith("findBy")) return maybeType(item);
	if (action === "findPage") {
		return objectOfTypes({
			items,
			total: integer,
			limit: integer,
			offset: integer,
		});
	}
	if (action === "findCursor") {
		return objectOfTypes({ items, limit: integer, next: maybeType(string) });
	}
	return action.startsWith("findMany") ? items : UNKNOWN;
}

/** Checks what a `change` sets, and gives the record it changes. */
function checkChange(step: Json, context: StepTypesContext): StepType {
	const { scope } = context;
	const target = presentType(typeOfValueAt(step.change, context));
	const decl = recordOf(target, scope);
	if (decl === undefined) return UNKNOWN;
	const clear = step.clear !== undefined;
	if (Array.isArray(step.keys)) {
		const fields = Object.fromEntries(
			step.keys.map((key) => [
				String(key),
				{
					...fieldOf(decl, String(key)),
					optional: true,
					...(clear ? { clearable: true } : {}),
				} as StepType,
			]),
		);
		const clears = step.keys.some((key) =>
			mayLack(fieldOf(decl, String(key)), scope),
		);
		checkFit(
			step.from,
			{ types: [objectOfTypes(fields)], clears },
			["from"],
			context,
		);
		return target;
	}
	if (typeof step.key === "string") {
		const expected = expectedOf(fieldOf(decl, step.key), scope);
		checkFit(
			step.value,
			{
				...expected,
				optional: expected.optional === true || step.ifPresent === true,
				nullable: expected.nullable === true || clear,
				clears: mayLack(fieldOf(decl, step.key), scope),
			},
			["value"],
			context,
		);
	}
	return target;
}

/** Checks what a write is given, and gives the entity as stored. */
function checkWrite(
	kind: "create" | "update" | "delete" | "restore",
	step: Json,
	context: StepTypesContext,
): StepType {
	const { dependencies } = context;
	const entity = entityOf(step[kind], context);
	if (entity === undefined) return UNKNOWN;
	const type = typeOfName(entity.name);
	if (kind !== "create") {
		// An entity, or its id where that is enough: not what would build one.
		const types = kind === "update" ? [type] : [type, fieldOf(entity, "id")];
		checkFit(step.value, { types, instance: true }, ["value"], context);
		return type;
	}
	const repository = dependencies.get(String(step.create));
	const tenant = scopeOfRepository(repository)?.key;
	// A scope that is wrong is told at the repository.
	if (
		repository?.spec.scope !== undefined &&
		!Object.hasOwn(fieldsOfDecl(entity) ?? {}, tenant ?? "")
	) {
		return type;
	}
	const scoped =
		tenant === undefined ? [] : [withOptional(fieldsOfInput(entity), [tenant])];
	checkFit(step.value, { types: [type, ...scoped] }, ["value"], context);
	return type;
}

/** An object of `fields` where `keys` may be left out. */
const withOptional = (fields: Fields, keys: readonly string[]): StepType =>
	objectOfTypes(
		Object.fromEntries(
			Object.entries(fields).map(([key, field]) => [
				key,
				keys.includes(key) ? maybeType(field) : field,
			]),
		),
	);

/** Checks the values a patch stores by key. */
function checkPatchValues(
	set: unknown,
	entity: Decl,
	context: StepTypesContext,
): void {
	for (const [key, value] of Object.entries(
		isObject(set) && !isLiteralEscape(set) ? set : {},
	)) {
		checkFit(
			value,
			{ types: [fieldOf(entity, key)], optional: true, nullable: true },
			["set", key],
			context,
		);
	}
}

/** Checks the numbers an increment adds by key. */
function checkAdded(by: unknown, context: StepTypesContext): void {
	for (const [key, value] of Object.entries(isObject(by) ? by : {})) {
		checkFit(value, maybe(number), ["by", key], context);
	}
}

/** Checks the values of `increment` and `patch`, whose keys are checked on their own. */
function checkAtomicWrite(
	kind: "increment" | "patch",
	step: Json,
	context: StepTypesContext,
): StepType {
	const { scope, dependencies } = context;
	const entity = entityOf(step[kind], context);
	if (entity === undefined) return UNKNOWN;
	const type = typeOfName(entity.name);
	checkFit(step.id, { types: [type, fieldOf(entity, "id")] }, ["id"], context);
	if (kind === "patch") {
		checkPatchValues(step.set, entity, context);
		checkWhere(step.where, entity, undefined, ["where"], true, context);
		return maybeType(type);
	}
	checkAdded(step.by, context);
	const { create } = step;
	if (create !== undefined) {
		const tenant = scopeOfRepository(dependencies.get(String(step[kind])))?.key;
		const fields = fieldsOfInput(entity);
		const known =
			!isObject(create) ||
			isLiteralEscape(create) ||
			Object.keys(create).every((key) => Object.hasOwn(fields, key));
		// A key that is not one is told with the step.
		if (known) {
			checkFit(
				create,
				{
					types: [
						withOptional(fields, [
							"id",
							...numericChangeKeysOf(entity, scope),
							...(tenant === undefined ? [] : [tenant]),
						]),
					],
				},
				["create"],
				context,
			);
		}
	}
	return type;
}

/** Checks the values of a step that writes many rows, whose keys are checked on their own. */
function checkManyWrite(
	kind: ManyKind,
	step: Json,
	context: StepTypesContext,
): StepType {
	const entity = entityOf(step[kind], context);
	const written = objectOfTypes({ count: number });
	if (entity === undefined) return written;
	checkWhere(
		step.where,
		entity,
		context.dependencies.get(String(step[kind])),
		["where"],
		false,
		context,
	);
	if (kind === "patchMany") {
		checkPatchValues(step.set, entity, context);
	} else if (kind === "incrementMany") {
		checkAdded(step.by, context);
	}
	return written;
}

/**
 * Checks the values `step`, of `kind`, is given against what takes them, and
 * tells the type of its result: `UNKNOWN` for what the spec does not declare.
 */
export function checkStepTypes(
	kind: string,
	step: Json,
	context: StepTypesContext,
): StepType {
	const { scope, dependencies } = context;
	switch (kind) {
		case "find":
			return checkRead(step, context);
		case "build": {
			const decl =
				typeof step.build === "string"
					? scope.decls.get(step.build)
					: undefined;
			if (decl?.kind !== "record" && decl?.kind !== "entity") return UNKNOWN;
			const type = typeOfName(decl.name);
			checkFit(step.values, { types: [type] }, ["values"], context);
			return type;
		}
		case "change":
			return checkChange(step, context);
		case "create":
		case "update":
		case "delete":
		case "restore":
			return checkWrite(kind, step, context);
		case "increment":
		case "patch":
			return checkAtomicWrite(kind, step, context);
		case "patchMany":
		case "incrementMany":
		case "deleteMany":
			return checkManyWrite(kind, step, context);
		case "call": {
			const useCase = dependencies.get(String(step.call));
			if (useCase?.kind !== "useCase") return UNKNOWN;
			const { input, response } = useCase.spec;
			checkFit(step.input, { types: [typeOfSpec(input)] }, ["input"], context);
			return typeOfSpec(response);
		}
		case "enqueue":
			return objectOfTypes({ id: string, stored: boolean });
		case "run": {
			const params = shapesOf({ types: [typeOfSpec(step.params)] }, scope);
			const fields =
				params?.[0]?.kind === "object" ? Object.values(params[0].fields) : [];
			for (const [index, arg] of (Array.isArray(step.args)
				? step.args
				: []
			).entries()) {
				const field = fields[index];
				if (field === undefined) break;
				checkFit(
					arg,
					{ ...expectedOf(field, scope), parsed: true },
					["args", index],
					context,
				);
			}
			return typeOfSpec(step.returns);
		}
		case "return":
			checkFit(step.return, { types: [context.response] }, ["return"], context);
			return UNKNOWN;
		case "ensure":
			if (step.ensure === "holds") {
				checkFit(step.value, { types: [string] }, ["value"], context);
			}
			return UNKNOWN;
		case "invoke": {
			const record = recordOf(typeOfValueAt(step.invoke, context), scope);
			const { method } = step;
			if (
				record !== undefined &&
				typeof method === "string" &&
				method !== "" &&
				!mayHaveMember(record, method)
			) {
				context.fail(
					"unknown_method",
					`"${method}" is not a method of ${record.name}.`,
					["method"],
				);
			}
			return UNKNOWN;
		}
		case "each":
			checkFit(step.each, { types: [listOfType(UNKNOWN)] }, ["each"], context);
			return UNKNOWN;
		default:
			return UNKNOWN;
	}
}
