import type { Step } from "./actions";
import type { StepPosition } from "./list";
import { isPlain } from "./references";

/** Where a list nested in a step is: the field that holds it and, in `of`, its case, or in `catch`, its entry. */
type ListPath = readonly (string | number)[];

/** The lists nested in `step`, in the order it declares them; none for a step without any. */
export function listsOf(
	step: Step,
): readonly (readonly [path: ListPath, steps: readonly Step[]])[] {
	if (Object.hasOwn(step, "each")) {
		return [[["steps"], step.steps as readonly Step[]]];
	}
	if (Object.hasOwn(step, "try")) {
		return [
			[["try"], step.try as readonly Step[]],
			...(step.catch as readonly Step[]).map(
				({ steps }, index) =>
					[["catch", index, "steps"], steps as readonly Step[]] as const,
			),
		];
	}
	if (!Object.hasOwn(step, "cases")) return [];
	const lists: [ListPath, readonly Step[]][] = [];
	for (const [field, held] of Object.entries(step)) {
		if (field === "of" && isPlain(held)) {
			for (const [name, steps] of Object.entries(held))
				lists.push([[field, name], steps as readonly Step[]]);
		} else if (Array.isArray(held)) lists.push([[field], held]);
	}
	return lists;
}

/** The exceptions `step` may throw by its declaration: the `error` of an `ensure`, and what its `catch` maps to. */
export function exceptionsOf(step: Step): readonly unknown[] {
	return [
		...(step.error === undefined ? [] : [step.error]),
		// The `catch` of a `try` is a list of steps, and maps to nothing.
		...(isPlain(step.catch) ? Object.values(step.catch) : []),
	];
}

/** Every step of `steps`, those of nested lists right after the step that holds them, each with where it is. */
export function everyStep(
	steps: readonly Step[],
	within: StepPosition | readonly [] = [],
): (readonly [position: StepPosition, step: Step])[] {
	return steps.flatMap((step, index) => {
		const position = [...within, index] as unknown as StepPosition;
		return [
			[position, step] as const,
			...listsOf(step).flatMap(([path, nested]) =>
				everyStep(nested, [...position, ...path]),
			),
		];
	});
}
