import { pipe } from "@esteira/core";
import type { Step } from "../use-case/steps/actions";
import type { StepsRun } from "../use-case/steps/engine";
import {
	enterStep,
	type StepOutput,
	type StepsCall,
} from "../use-case/steps/list";

/** The state the engine hands to a node: the call it runs for. What the steps bound is in the call. */
interface State {
	readonly input: StepsCall;
}

type Node = (state: State) => Promise<StepOutput>;

/**
 * `pipe` for a list known only at run time: its own overloads infer the state
 * from up to twelve stages written in place.
 */
const pipeOf = pipe as unknown as (name: string) => (
	...stages: readonly Readonly<Record<string, Node>>[]
) => {
	run(input: State["input"]): Promise<StepOutput>;
};

/**
 * The steps of a use case as a pipe of `@esteira/core`, one node per step,
 * compiled once and run by each call. The engine decides which node runs; what
 * a step does is `enterStep`, as in the interpreter, with the names bound kept
 * in the call. After a `return`, the nodes left do nothing. A node is named by
 * its index, never by the `as` of its step, which could be a name the engine
 * reserves.
 *
 * An error of a step leaves the engine as it was thrown, and no value is
 * captured: nothing observes the run.
 */
export function compileSteps(
	useCaseName: string,
	steps: readonly Step[],
): StepsRun {
	const stages = steps.map(
		(step, index): Record<string, Node> => ({
			[`step-${index}`]: ({ input: call }) => enterStep(step, [index], call),
		}),
	);
	const compiled = pipeOf(useCaseName)(...stages);
	return async (call) => {
		await compiled.run(call);
	};
}
