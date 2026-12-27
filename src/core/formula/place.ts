import type { AccessDeclaration } from "../use-case/types/access.interface";
import type { RouteSettings } from "../use-case/types/route.interface";
import { FormulaConflict, InvalidFormula } from "./exceptions";
import { FORMULA_OPERATIONS } from "./formula";
import type {
	FormulaOperation,
	FormulaOrigin,
	FormulaPart,
	FormulaPartAround,
	FormulaPlan,
	FormulaUseCase,
} from "./types/formula.interface";

/** Where a resource serves the use cases of the formulas of its entity. @experimental */
export interface FormulaPlace {
	/** Who serves them, for the messages. */
	readonly source: string;
	/** The path of the resource, as `"/posts"`. */
	readonly path: string;
	/** Its `access`: one for all, or one by operation. */
	readonly access?: unknown;
	/** The name of its entity, by which a use case made as a standard operation is told from that one. */
	readonly entity?: string;
	/** The operations it serves. */
	readonly actions: readonly string[];
}

/** A use case of a formula, as a resource serves it. @experimental */
export interface PlacedUseCase {
	readonly name: string;
	readonly plugin: FormulaUseCase["plugin"];
	readonly options: Readonly<Record<string, unknown>>;
	/** With the path of the resource before its own. */
	readonly route?: RouteSettings;
	/** That of the resource, or of the formula: one of them says it. */
	readonly access: AccessDeclaration;
	readonly origin: FormulaOrigin;
	/** What takes its place, or runs around it; present only when something does. */
	readonly around?: FormulaPartAround;
	/** The options formulas add to what it does, the owner above all: what a use case in its place has to keep. */
	readonly guards: Readonly<Record<string, unknown>>;
}

/** What the formulas add to a standard operation of a resource. @experimental */
export interface PlacedOperation {
	/** Their options, but for `access`. */
	readonly options: Readonly<Record<string, unknown>>;
	/** The formulas that add to it. */
	readonly origins: readonly FormulaOrigin[];
}

/** What the formulas of an entity give a resource. @experimental */
export interface PlacedFormulas {
	readonly useCases: readonly PlacedUseCase[];
	readonly operations: Readonly<
		Partial<Record<FormulaOperation, PlacedOperation>>
	>;
	/** The route of a standard operation. */
	routeOf(operation: FormulaOperation): RouteSettings;
	/** Who may call `operation`; `undefined` when nothing says it. */
	accessOf(operation: string): AccessDeclaration | undefined;
}

/** The route of each operation of a resource at `path`. @internal */
export function resourceRouteOf(
	action: FormulaOperation,
	path: string,
): RouteSettings {
	switch (action) {
		case "create":
			return { method: "post", path, status: 201 };
		case "list":
			return { method: "get", path };
		case "get":
			return { method: "get", path: `${path}/{id}` };
		case "update":
			return { method: "patch", path: `${path}/{id}` };
		default:
			return { method: "delete", path: `${path}/{id}` };
	}
}

const OPERATION_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The operation a command has for each of `operations`, those a resource
 * gives: itself, or what `names` calls it. A name for none of them, one that
 * is not an identifier, and one of two operations are refused with `invalid`.
 * @internal
 */
export function operationNamesOf(
	names: unknown,
	operations: readonly string[],
	invalid: (reason: string) => never,
): Readonly<Record<string, string>> {
	if (names !== undefined && !isObject(names)) {
		invalid("names must be an object: an operation -> its name in the command");
	}
	const given = (names ?? {}) as Readonly<Record<string, unknown>>;
	const stray = Object.keys(given).find((name) => !operations.includes(name));
	if (stray !== undefined) {
		invalid(
			`names has "${stray}", which is not one of the operations of the resource (${operations.join(", ")})`,
		);
	}
	const taken = new Set<string>();
	return Object.fromEntries(
		[...new Set(operations)].map((operation) => {
			const name =
				(Object.hasOwn(given, operation) ? given[operation] : undefined) ??
				operation;
			if (
				typeof name !== "string" ||
				!OPERATION_NAME.test(name) ||
				name === "__proto__"
			) {
				return invalid(
					`the name "${String(name)}" of "${operation}" must be an identifier`,
				);
			}
			if (taken.has(name)) {
				invalid(`names gives two operations the name "${name}"`);
			}
			taken.add(name);
			return [operation, name];
		}),
	);
}

/** A text equal for equal declarations, whatever the order of their keys. @internal */
export const textOf = (value: unknown): string =>
	JSON.stringify(value, (_key, item: unknown) =>
		typeof item === "object" && item !== null && !Array.isArray(item)
			? Object.fromEntries(
					Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
				)
			: item,
	);

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether `access`, that of a resource, is by operation: it has an entry for
 * one of `names`. An entry for anything else is then refused, since it would
 * leave an operation open without a word. @internal
 */
export function isAccessByOperation(
	source: string,
	access: unknown,
	names: readonly string[],
): access is Readonly<Record<string, AccessDeclaration | undefined>> {
	if (
		!isObject(access) ||
		!Object.keys(access).some((key) => names.includes(key))
	) {
		return false;
	}
	const stray = Object.keys(access).find((key) => !names.includes(key));
	if (stray !== undefined) {
		throw new InvalidFormula({
			source,
			details: {
				reason: `the access of the resource names "${stray}", which is not one of its operations (${names.join(", ")})`,
			},
		});
	}
	return true;
}

/**
 * `options` of an operation with those of `more`: what each leaves out of the
 * input is left out, and of any other option the one of `more` wins. @internal
 */
export function joinedOptions(
	options: Readonly<Record<string, unknown>>,
	more: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	const joined = { ...options, ...more };
	if (Array.isArray(options.omit) && Array.isArray(more.omit)) {
		joined.omit = [...new Set([...options.omit, ...more.omit])];
	}
	return joined;
}

/** The name of the use case plugin `value` is made by. */
const pluginNameOf = ({ plugin }: FormulaUseCase): string =>
	typeof plugin === "string" ? plugin : plugin.name;

/**
 * The options of the use case `part`, with those the formulas add to the
 * standard operation it is made as (`list`, for one that lists by title). Its
 * own win over those of its formula; over those of another one, it is refused.
 */
function useCaseOptionsOf(
	source: string,
	part: Extract<FormulaPart, { readonly kind: "useCase" }>,
	plan: FormulaPlan,
	entity: string | undefined,
): Readonly<Record<string, unknown>> {
	const maker = pluginNameOf(part.value);
	// Made as a standard operation, it would have the name of that one.
	const named =
		maker !== part.name &&
		(FORMULA_OPERATIONS as readonly string[]).includes(maker) &&
		part.value.options?.name === undefined &&
		entity !== undefined
			? {
					name: `${part.name.charAt(0).toUpperCase()}${part.name.slice(1)}${entity}`,
				}
			: {};
	const own: Readonly<Record<string, unknown>> = {
		...part.value.options,
		...named,
	};
	let added: Readonly<Record<string, unknown>> = {};
	for (const operation of plan.parts) {
		if (
			operation.kind !== "operation" ||
			operation.name !== pluginNameOf(part.value)
		) {
			continue;
		}
		const { access: _, ...options } = operation.value;
		added = joinedOptions(added, options);
		for (const option of Object.keys(options)) {
			if (
				option !== "omit" &&
				Object.hasOwn(own, option) &&
				operation.origin.formula !== part.origin.formula
			) {
				throw new FormulaConflict({
					source,
					details: {
						formula: operation.origin.formula,
						part: "option",
						name: `${part.name}.${option}`,
						owner: `the formula "${part.origin.formula}"`,
					},
				});
			}
		}
	}
	return joinedOptions(added, own);
}

/** The options of `options` that a formula adds to the operation the use case `part` is made as, and its owner; not what its input and its access already show. */
function guardsOf(
	part: Extract<FormulaPart, { readonly kind: "useCase" }>,
	plan: FormulaPlan,
	options: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	const names = new Set<string>(["owner"]);
	for (const { kind, name, value } of plan.parts) {
		if (kind !== "operation" || name !== pluginNameOf(part.value)) continue;
		for (const option of Object.keys(value)) names.add(option);
	}
	return Object.fromEntries(
		Object.entries(options).filter(
			([option, value]) =>
				names.has(option) &&
				value !== undefined &&
				option !== "access" &&
				option !== "omit",
		),
	);
}

/** An access a formula gives to an operation. */
interface GivenAccess {
	readonly access: AccessDeclaration;
	readonly formula: string;
}

/** The accesses the formulas of `plan` give to the standard operation `name`. */
const operationAccessOf = (plan: FormulaPlan, name: string): GivenAccess[] =>
	plan.parts.flatMap((part) =>
		part.kind === "operation" &&
		part.name === name &&
		part.value.access !== undefined
			? [
					{
						access: part.value.access as AccessDeclaration,
						formula: part.origin.formula,
					},
				]
			: [],
	);

/**
 * Places the use cases and the operations of `plan` in a resource: their
 * routes under its path, and their access. The entry of the resource for an
 * operation wins over that of any formula, and that a use case has of its own
 * over the one its formula gives the operation it is made as. One declaration
 * for all of them that differs from that of a formula is refused, and so are
 * two formulas that differ, over an operation or a use case made as it, since
 * either could let in who the other does not.
 *
 * @experimental
 */
export function placeFormulas(
	plan: FormulaPlan,
	{ source, path, access, entity, actions }: FormulaPlace,
): PlacedFormulas {
	const useCases = plan.parts.flatMap((part) =>
		part.kind === "useCase" ? [part] : [],
	);
	const names: readonly string[] = [
		...FORMULA_OPERATIONS,
		...useCases.map(({ name }) => name),
	];
	const byOperation = isAccessByOperation(source, access, names);
	if (useCases.length === 0 && actions.length === 0) {
		throw new InvalidFormula({
			source,
			details: {
				reason:
					"the resource gives no operation: its actions are empty, and its formulas give no use case",
			},
		});
	}
	const optionsOf = new Map(
		useCases.map((part) => [
			part.name,
			useCaseOptionsOf(source, part, plan, entity),
		]),
	);

	const given = new Map<string, readonly GivenAccess[]>(
		useCases.map(({ name, origin, value }) => [
			name,
			value.access === undefined
				? operationAccessOf(plan, pluginNameOf(value))
				: [
						{ access: value.access, formula: origin.formula },
						// It does what the operation does, which another formula guards.
						...operationAccessOf(plan, pluginNameOf(value)).filter(
							({ formula }) => formula !== origin.formula,
						),
					],
		]),
	);
	const operations: Partial<Record<FormulaOperation, PlacedOperation>> = {};
	for (const part of plan.parts) {
		if (part.kind !== "operation" || !actions.includes(part.name)) continue;
		const { access: _, ...options } = part.value;
		given.set(part.name, operationAccessOf(plan, part.name));
		const before = operations[part.name as FormulaOperation];
		operations[part.name as FormulaOperation] = {
			options: joinedOptions(before?.options ?? {}, options),
			origins: [...(before?.origins ?? []), part.origin],
		};
	}

	const accessOf = (operation: string): AccessDeclaration | undefined => {
		// An entry left empty says nothing: it takes no access away.
		const entry =
			byOperation && Object.hasOwn(access, operation)
				? access[operation]
				: undefined;
		if (entry !== undefined && entry !== null) return entry;
		const [first, ...others] = given.get(operation) ?? [];
		const refuse = (formula: string, owner: string): never => {
			throw new FormulaConflict({
				source,
				details: {
					formula,
					part: "access",
					name: operation,
					owner: `${owner}, and another one (give access by operation, with an entry for "${operation}")`,
				},
			});
		};
		const differs = (one: unknown, { access }: GivenAccess): boolean =>
			textOf(one) !== textOf(access);
		if (!byOperation && access !== undefined) {
			for (const each of first === undefined ? [] : [first, ...others]) {
				if (differs(access, each)) {
					refuse(each.formula, "the resource, for every operation");
				}
			}
			return access as AccessDeclaration;
		}
		const other = others.find((each) => differs(first?.access, each));
		if (other !== undefined) {
			refuse(other.formula, `the formula "${first?.formula}"`);
		}
		return first?.access;
	};
	/** `accessOf`, but for an operation kept for its owner that anyone may call: nothing says who calls. */
	const checkedAccessOf = (
		operation: string,
	): AccessDeclaration | undefined => {
		const allowed = accessOf(operation);
		if (allowed?.public !== true) return allowed;
		const { owner } =
			optionsOf.get(operation) ??
			operations[operation as FormulaOperation]?.options ??
			{};
		if (!isObject(owner)) return allowed;
		const by = useCases.find(({ name }) => name === operation);
		const guard =
			plan.parts.find(
				({ kind, name, value }) =>
					kind === "operation" &&
					name === (by === undefined ? operation : pluginNameOf(by.value)) &&
					isObject(value) &&
					value.owner === owner,
			) ?? by;
		const context = String(owner.context);
		throw new InvalidFormula({
			source,
			details: {
				reason: `"${operation}" is public, and the formula "${guard?.origin.formula}" keeps it for the owner, who is "${context}" of the context: nothing in a public call says who that is. Give it an access that asks for a caller, as { ${operation}: { context: { ${context}: "subject" } } }, or leave it out of what the formula guards, with { use, without: ["${guard?.name}"] }. When the server puts "${context}" in the context itself, write "${operation}" by hand with the same owner`,
			},
		});
	};

	// Their author did not write these operations: none is open by silence.
	const [silent, ...more] = useCases.filter(
		({ name }) => checkedAccessOf(name) === undefined,
	);
	if (silent !== undefined) {
		const { name, origin } = silent;
		throw new InvalidFormula({
			source,
			details: {
				reason: `nothing says who may call "${name}", which the formula "${origin.formula}" adds${more.length === 0 ? "" : ` (nor ${more.map((part) => `"${part.name}"`).join(", ")})`}: give the resource an entry for it in access, as { ${name}: { scopes: ["..."] } }, or { ${name}: { public: true } } if anyone may`,
				withoutAccess: [name, ...more.map((part) => part.name)],
			},
		});
	}

	return {
		useCases: useCases.map((part) => {
			const { name, origin, value, around } = part;
			const { plugin, route } = value;
			const options = optionsOf.get(name) ?? {};
			return {
				name,
				plugin,
				options,
				...(route === undefined
					? {}
					: { route: { ...route, path: `${path}${route.path ?? ""}` } }),
				access: checkedAccessOf(name) as AccessDeclaration,
				origin,
				...(around === undefined ? {} : { around }),
				guards: guardsOf(part, plan, options),
			};
		}),
		operations,
		routeOf: (operation) => resourceRouteOf(operation, path),
		accessOf: checkedAccessOf,
	};
}
