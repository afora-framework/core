import type { Step } from "./actions";
import type { StepsCall } from "./list";

/**
 * Where a list made by `stepsOf` carries what runs it, and the class declared
 * with that list its {@link CompiledSteps}. A symbol key, so that the list
 * stays the list it is for whatever reads its steps.
 *
 * The mark is lost when the steps are spread into another list (as the ready
 * use cases of `std` do), and a second copy of `@afora/core` has another
 * symbol: the list is then interpreted, with the same result. A form of step
 * that needs the engine must be refused at declaration when there is none.
 */
export const StepsEngineKey = Symbol("steps-engine");

/**
 * Runs a list once, in `call`, which then holds what its `return` gave. Each
 * step goes through `enterStep`, as in the interpreter.
 */
export type StepsRun = (call: StepsCall) => Promise<void>;

/** A list and what runs it: a subclass may declare other `steps`, which `run` does not know. */
export interface CompiledSteps {
	readonly steps: readonly Step[];
	readonly run: StepsRun;
}

/** Prepares the steps of a use case, checked already, to be run many times. */
export type StepsEngine = (
	useCaseName: string,
	steps: readonly Step[],
) => StepsRun;

/** The engine `steps` chose, if any; without one, `executeSteps` interprets them. */
export function stepsEngineOf(steps: unknown): StepsEngine | undefined {
	return (steps as { readonly [StepsEngineKey]?: StepsEngine })[StepsEngineKey];
}
