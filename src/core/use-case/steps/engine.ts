import type { Step, StepFrame } from "./actions";

/**
 * Where a list made by `stepsOf` carries what runs it, and the class declared
 * with that list its {@link StepsRun}. A symbol key, so that the list stays
 * the list it is for whatever reads its steps.
 */
export const StepsEngineKey = Symbol("steps-engine");

/**
 * Runs a list once and gives the value of its `return`. `frameOf` makes what
 * a step reads, from what gives the value bound to a name.
 */
export type StepsRun = (
	frameOf: (bound: (name: string) => unknown) => StepFrame,
) => Promise<unknown>;

/** Prepares the steps of a use case, checked already, to be run many times. */
export type StepsEngine = (
	useCaseName: string,
	steps: readonly Step[],
) => StepsRun;

/** The engine `steps` chose, if any; without one, `executeSteps` interprets them. */
export function stepsEngineOf(steps: unknown): StepsEngine | undefined {
	return (steps as { readonly [StepsEngineKey]?: StepsEngine })[StepsEngineKey];
}
