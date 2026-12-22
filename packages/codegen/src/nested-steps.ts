import { isObject } from "./spec/field";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

/**
 * The keys that name a kind of step and that a step of another kind holds as
 * one of its fields, with that kind: an `increment` says what to `create`.
 */
const FIELD_OF: Readonly<Record<string, string>> = { create: "increment" };

/** Whether `step` is of `kind`: it has the key of it, and not as a field of another kind. */
export function isStepOf(step: Json, kind: string): boolean {
	const holder = Object.hasOwn(FIELD_OF, kind) ? FIELD_OF[kind] : undefined;
	return (
		Object.hasOwn(step, kind) &&
		(holder === undefined || !Object.hasOwn(step, holder))
	);
}

/** The lists nested in `step`, each with where it is in the step; none for a step without any. */
export function listsOf(
	step: Json,
): (readonly [path: Path, steps: readonly unknown[]])[] {
	if (Object.hasOwn(step, "each")) {
		return Array.isArray(step.steps) ? [[["steps"], step.steps]] : [];
	}
	if (Object.hasOwn(step, "try")) {
		const handlers = Array.isArray(step.catch) ? step.catch : [];
		return listsAmong([
			[["try"], step.try],
			...handlers.map((handler, index): [Path, unknown] => [
				["catch", index, "steps"],
				isObject(handler) ? handler.steps : undefined,
			]),
		]);
	}
	if (!Object.hasOwn(step, "cases")) return [];
	const lists: [Path, unknown][] = Object.entries(step).flatMap(
		([field, held]): [Path, unknown][] =>
			field === "of" && isObject(held)
				? Object.entries(held).map(([name, steps]) => [[field, name], steps])
				: field === "present" || field === "absent" || field === "default"
					? [[[field], held]]
					: [],
	);
	return listsAmong(lists);
}

const listsAmong = (lists: readonly [Path, unknown][]) =>
	lists.filter((list): list is [Path, unknown[]] => Array.isArray(list[1]));

/** `step` with each of its nested lists as `change` gives it. */
export function withLists(
	step: Json,
	change: (steps: readonly unknown[]) => unknown,
): Json {
	return listsOf(step).reduce<unknown>(
		(copy, [path, steps]) => replacedAt(copy, path, change(steps)),
		{ ...step },
	) as Json;
}

/** A copy of `holder` with `value` at `path`, which it has; what is beside the path is shared. */
function replacedAt(
	holder: unknown,
	[key, ...rest]: Path,
	value: unknown,
): unknown {
	if (key === undefined) return value;
	const copy = Array.isArray(holder) ? [...holder] : { ...(holder as Json) };
	(copy as Record<string | number, unknown>)[key] = replacedAt(
		(copy as Record<string | number, unknown>)[key],
		rest,
		value,
	);
	return copy;
}

/**
 * How deep lists of steps are followed. The validator refuses fewer, so no
 * valid spec has steps below.
 */
export const MAX_LISTS = 24;

/**
 * Every step of `implementation`, those of nested lists right after the one
 * that holds them, with where each is in it; none for one in code, nor below
 * `MAX_LISTS` lists, which no valid spec has.
 */
export function everyStepOf(
	implementation: unknown,
): { readonly step: Json; readonly path: Path }[] {
	const visit = (
		steps: readonly unknown[],
		within: Path,
		depth: number,
	): { step: Json; path: Path }[] =>
		steps.flatMap((step, index) => {
			if (!isObject(step)) return [];
			const path = [...within, index];
			return [
				{ step, path },
				...(depth >= MAX_LISTS ? [] : listsOf(step)).flatMap(([list, nested]) =>
					visit(nested, [...path, ...list], depth + 1),
				),
			];
		});
	return isObject(implementation) && Array.isArray(implementation.steps)
		? visit(implementation.steps, ["steps"], 0)
		: [];
}

/** Whether a list of steps ends the use case whatever happens, when none of them fails. */
function alwaysReturns(steps: unknown): boolean {
	return (
		Array.isArray(steps) &&
		steps.some((step) => {
			if (!isObject(step) || step.when !== undefined) return false;
			if (Object.hasOwn(step, "return")) return true;
			// The items of an `each` may be none, and a value may have no case.
			const whole =
				Object.hasOwn(step, "try") ||
				(Object.hasOwn(step, "cases") &&
					(step.of === undefined
						? step.present !== undefined && step.absent !== undefined
						: step.default !== undefined));
			const lists = listsOf(step);
			return (
				whole &&
				lists.length > 0 &&
				lists.every(([, list]) => alwaysReturns(list))
			);
		})
	);
}

/**
 * What the `catch` of a `try` step does with an error of its list: `"goes on"`
 * when the steps after the `try` may run, so that a check in the list does not
 * guard them; `"returns"` when an entry always ends the use case; `"passes"`
 * when none is for it. `error` is the name of the error, and without it, any.
 */
export function outcomeOfTry(
	step: Json,
	error: string | undefined,
): "goes on" | "returns" | "passes" {
	let returns = false;
	for (const handler of Array.isArray(step.catch) ? step.catch : []) {
		if (!isObject(handler)) continue;
		const { on, when, steps } = handler;
		if (error !== undefined && Array.isArray(on) && !on.includes(error)) {
			continue;
		}
		if (!alwaysReturns(steps)) return "goes on";
		returns = when === undefined && (error !== undefined || on === undefined);
		// The first entry for an error is the only one.
		if (returns) break;
	}
	return returns ? "returns" : "passes";
}

/** The name of the exception an `ensure` throws; `undefined` for another step. */
export function ensuredErrorOf(step: Json): string | undefined {
	if (step.ensure === undefined) return undefined;
	const error = isObject(step.error) ? step.error.core : step.error;
	return typeof error === "string" ? error : undefined;
}
