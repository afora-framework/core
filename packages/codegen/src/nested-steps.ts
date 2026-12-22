import { isObject } from "./spec/field";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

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
