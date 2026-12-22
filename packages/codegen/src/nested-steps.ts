import { isObject } from "./spec/field";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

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

/** Every step of `implementation`, those of nested lists right after the one that holds them, with where each is in it; none for one in code. */
export function everyStepOf(
	implementation: unknown,
): { readonly step: Json; readonly path: Path }[] {
	const visit = (
		steps: readonly unknown[],
		within: Path,
	): { step: Json; path: Path }[] =>
		steps.flatMap((step, index) => {
			if (!isObject(step)) return [];
			const path = [...within, index];
			return [
				{ step, path },
				...listsOf(step).flatMap(([list, nested]) =>
					visit(nested, [...path, ...list]),
				),
			];
		});
	return isObject(implementation) && Array.isArray(implementation.steps)
		? visit(implementation.steps, ["steps"])
		: [];
}
