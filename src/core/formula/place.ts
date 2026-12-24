import type { AccessDeclaration } from "../use-case/types/access.interface";
import type { RouteSettings } from "../use-case/types/route.interface";
import { FormulaConflict, InvalidFormula } from "./exceptions";
import { FORMULA_OPERATIONS } from "./formula";
import type {
	FormulaOperation,
	FormulaOrigin,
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
	readonly access?: AccessDeclaration;
	readonly origin: FormulaOrigin;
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

/** A text equal for equal declarations, whatever the order of their keys. */
const textOf = (value: unknown): string =>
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
 * Places the use cases and the operations of `plan` in a resource: their
 * routes under its path, and their access. The entry of the resource for an
 * operation wins over that of the formula; one declaration for all of them
 * that differs from that of the formula is refused, since either could let in
 * who the other does not.
 *
 * @experimental
 */
export function placeFormulas(
	plan: FormulaPlan,
	{ source, path, access, actions }: FormulaPlace,
): PlacedFormulas {
	const useCases = plan.parts.flatMap((part) =>
		part.kind === "useCase" ? [part] : [],
	);
	const names: readonly string[] = [
		...FORMULA_OPERATIONS,
		...useCases.map(({ name }) => name),
	];
	const byOperation =
		isObject(access) && Object.keys(access).some((key) => names.includes(key));
	if (byOperation) {
		const stray = Object.keys(access).find((key) => !names.includes(key));
		if (stray !== undefined) {
			throw new InvalidFormula({
				source,
				details: {
					reason: `the access of the resource names "${stray}", which is not one of its operations (${names.join(", ")})`,
				},
			});
		}
	}

	const given = new Map<
		string,
		{ readonly access: AccessDeclaration; readonly formula: string }
	>();
	const operations: Partial<Record<FormulaOperation, PlacedOperation>> = {};
	for (const part of plan.parts) {
		if (part.kind === "useCase" && part.value.access !== undefined) {
			given.set(part.name, {
				access: part.value.access,
				formula: part.origin.formula,
			});
		}
		if (part.kind !== "operation" || !actions.includes(part.name)) continue;
		const { access: own, ...options } = part.value;
		if (own !== undefined) {
			given.set(part.name, {
				access: own as AccessDeclaration,
				formula: part.origin.formula,
			});
		}
		const before = operations[part.name as FormulaOperation];
		operations[part.name as FormulaOperation] = {
			options: { ...before?.options, ...options },
			origins: [...(before?.origins ?? []), part.origin],
		};
	}

	const accessOf = (operation: string): AccessDeclaration | undefined => {
		const formula = given.get(operation);
		if (byOperation) {
			return Object.hasOwn(access, operation)
				? (access[operation] as AccessDeclaration)
				: formula?.access;
		}
		if (access === undefined) return formula?.access;
		if (formula !== undefined && textOf(access) !== textOf(formula.access)) {
			throw new FormulaConflict({
				source,
				details: {
					formula: formula.formula,
					part: "access",
					name: operation,
					owner: `the resource, for every operation, and another one (give access by operation, with an entry for "${operation}")`,
				},
			});
		}
		return access as AccessDeclaration;
	};

	return {
		useCases: useCases.map(({ name, origin, value }) => {
			const { plugin, options = {}, route } = value;
			const allowed = accessOf(name);
			return {
				name,
				plugin,
				options,
				...(route === undefined
					? {}
					: { route: { ...route, path: `${path}${route.path ?? ""}` } }),
				...(allowed === undefined ? {} : { access: allowed }),
				origin,
			};
		}),
		operations,
		routeOf: (operation) => resourceRouteOf(operation, path),
		accessOf,
	};
}
