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
): (readonly [path: readonly string[], steps: readonly unknown[]])[] {
	if (Object.hasOwn(step, "each")) {
		return Array.isArray(step.steps) ? [[["steps"], step.steps]] : [];
	}
	if (!Object.hasOwn(step, "cases")) return [];
	const lists: [readonly string[], unknown][] = Object.entries(step).flatMap(
		([field, held]): [readonly string[], unknown][] =>
			field === "of" && isObject(held)
				? Object.entries(held).map(([name, steps]) => [[field, name], steps])
				: field === "present" || field === "absent" || field === "default"
					? [[[field], held]]
					: [],
	);
	return lists.filter((list): list is [readonly string[], unknown[]] =>
		Array.isArray(list[1]),
	);
}

/** `step` with each of its nested lists as `change` gives it. */
export function withLists(
	step: Json,
	change: (steps: readonly unknown[]) => unknown,
): Json {
	const copy: Json = { ...step };
	for (const [[field, name], steps] of listsOf(step)) {
		if (field === undefined) continue;
		copy[field] =
			name === undefined
				? change(steps)
				: { ...(copy[field] as Json), [name]: change(steps) };
	}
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
