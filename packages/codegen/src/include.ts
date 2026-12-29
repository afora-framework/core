import { checkAggregate } from "./aggregate";
import { parentRepositoriesOf } from "./graph";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { keysOfWhere } from "./where-operators";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

/** What an include of a `find` step takes. */
const OPTIONS = ["where", "orderBy", "limit", "count", "by", "give"];
const INCLUDING = /^(?:findBy.+|findManyBy.+|findMany|findPage|findCursor)$/;

const isRef = (value: unknown): boolean =>
	typeof value === "string" && value.startsWith("$");

const actionOf = (options: unknown): string => {
	if (!isObject(options)) return "findMany";
	if (options.give !== undefined) return "aggregate";
	return options.count === true ? "count" : "findMany";
};

/** The repository dependencies the `include` of `step` names, and the read each is. */
export const includesOfStep = (
	step: Json,
): readonly { readonly name: string; readonly action: string }[] =>
	typeof step.find === "string" && isObject(step.include)
		? Object.entries(step.include).map(([name, options]) => ({
				name,
				action: actionOf(options),
			}))
		: [];

/** What `checkInclude` needs of the check of the use case. */
interface IncludeContext {
	readonly dependencies: ReadonlyMap<string, Decl>;
	readonly scope: Scope;
	readonly keysOf: (entity: Decl) => readonly string[];
	readonly fail: (
		code: string,
		message: string,
		at: Path,
		meant?: { readonly name: string; readonly among: readonly string[] },
	) => void;
}

/** The keys of `child` that hold the id of the entities `parent` stores. */
function parentKeys(parent: Decl, child: Decl, scope: Scope): string[] {
	const { parents } = child.spec;
	if (!isObject(parents)) return [];
	return Object.entries(parents)
		.filter(([, held]) =>
			parentRepositoriesOf({ held }).some(
				(name) =>
					name === parent.name ||
					(scope.decls.get(name)?.kind === "repository" &&
						scope.decls.get(name)?.spec.entity === parent.spec.entity),
			),
		)
		.map(([key]) => key);
}

/**
 * Checks the `include` of a `find` step, as the use case does when it is
 * declared: each is a repository dependency whose `parents` name the
 * repository read, with options a read takes.
 */
export function checkInclude(step: Json, context: IncludeContext): void {
	const { dependencies, scope, keysOf, fail } = context;
	const { find, include } = step;
	if (!isObject(include) || Object.keys(include).length === 0) {
		fail(
			"invalid_include",
			"include must hold the children to load, by repository dependency.",
			["include"],
		);
		return;
	}
	const [reads = "", action = ""] =
		typeof find === "string" ? find.split(".") : [];
	if (!INCLUDING.test(action)) {
		fail("invalid_include", `"${action}" gives no entity to include in.`, [
			"include",
		]);
		return;
	}
	const parent = dependencies.get(reads);
	// Told at `find`.
	if (parent?.kind !== "repository") return;
	for (const [name, options] of Object.entries(include)) {
		const at = ["include", name];
		const wrong = (message: string, path: Path = []) =>
			fail("invalid_include", message, [...at, ...path]);
		if (name === "entity") {
			wrong('"entity" is the entity read: name the dependency otherwise.');
			continue;
		}
		const child = dependencies.get(name);
		if (child?.kind !== "repository") {
			fail(
				"unknown_dependency",
				`"${name}" is not a repository dependency.`,
				at,
				{
					name,
					among: [...dependencies]
						.filter(([, decl]) => decl.kind === "repository")
						.map(([key]) => key),
				},
			);
			continue;
		}
		if (!isObject(options)) {
			wrong(`The options of "${name}" must be an object.`);
			continue;
		}
		const extra = Object.keys(options).find((key) => !OPTIONS.includes(key));
		if (extra !== undefined) {
			wrong(`"${extra}" is not one of ${OPTIONS.join(", ")}.`, [extra]);
			continue;
		}
		const keys = parentKeys(parent, child, scope);
		const named = keys.map((key) => `"${key}"`);
		if (keys.length === 0) {
			wrong(
				`The repository "${child.name}" does not name "${parent.name}" in its "parents".`,
			);
			continue;
		}
		const { by, count, where, orderBy, limit, give } = options;
		if (by === undefined ? keys.length > 1 : !keys.includes(by as string)) {
			wrong(
				`"by" must say which key holds the parent: ${named.join(" or ")}.`,
				by === undefined ? [] : ["by"],
			);
			continue;
		}
		const held = (by ?? keys[0]) as string;
		if (count !== undefined && count !== true) {
			wrong('"count" must be true.', ["count"]);
		} else if (count && (orderBy !== undefined || limit !== undefined)) {
			wrong('"count" takes neither "orderBy" nor "limit".');
		}
		const entity =
			typeof child.spec.entity === "string"
				? scope.decls.get(child.spec.entity)
				: undefined;
		const known = entity?.kind === "entity" ? keysOf(entity) : undefined;
		if (give !== undefined) {
			if (
				count !== undefined ||
				orderBy !== undefined ||
				limit !== undefined
			) {
				wrong('"give" takes neither "count", "orderBy" nor "limit".');
			}
			if (entity?.kind === "entity") {
				checkAggregate({ give }, { entity, scope, at, fail });
			}
		}
		const checkKey = (key: string, path: Path) => {
			if (known === undefined || known.includes(key)) return;
			fail(
				"unknown_key",
				`"${key}" is not a key of "${entity?.name}".`,
				[...at, ...path],
				{ name: key, among: known },
			);
		};
		if (isObject(where)) {
			for (const { key, path } of keysOfWhere(
				where,
				known ?? [],
				(message, wrongAt) => wrong(message, ["where", ...wrongAt]),
			)) {
				if (key === held) {
					wrong(`"where" cannot hold "${key}", which is the parent.`, [
						"where",
						...path,
					]);
				} else checkKey(key, ["where", ...path]);
			}
		} else if (where !== undefined && !isRef(where)) {
			wrong('"where" must be an object.', ["where"]);
		}
		if (Array.isArray(orderBy)) {
			for (const [index, order] of orderBy.entries()) {
				if (isRef(order)) continue;
				const direction = isObject(order) ? order.direction : undefined;
				if (
					!isObject(order) ||
					typeof order.key !== "string" ||
					Object.keys(order).some((k) => k !== "key" && k !== "direction") ||
					!(
						direction === undefined ||
						direction === "asc" ||
						direction === "desc" ||
						isRef(direction)
					)
				) {
					wrong(
						'Expected an order with "key" and optional "direction", "asc" or "desc".',
						["orderBy", index],
					);
				} else if (!isRef(order.key)) {
					checkKey(order.key, ["orderBy", index, "key"]);
				}
			}
		} else if (orderBy !== undefined && !isRef(orderBy)) {
			wrong('"orderBy" must be an array.', ["orderBy"]);
		}
		const computed = isRef(limit) || isObject(limit);
		if (
			limit !== undefined &&
			!computed &&
			!(Number.isSafeInteger(limit) && (limit as number) >= 0)
		) {
			wrong('Expected a nonnegative integer for "limit".', ["limit"]);
		}
	}
}
