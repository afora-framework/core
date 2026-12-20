import { pipe } from "@esteira/core";
import { runStep, type Step, type StepFrame } from "../use-case/steps/actions";
import type { StepsRun } from "../use-case/steps/engine";

/** What a node gives: the result of its step in an object, so that a record with a `then` is not awaited. */
interface Output {
	readonly result: unknown;
}

/** The state the engine hands to a node: the entry of the run, and the output of each node that ended. */
type State = Readonly<Record<string, Output>> & {
	readonly input: Parameters<StepsRun>[0];
};

type Node = (state: State) => Output | Promise<Output>;

/**
 * `pipe` for a list known only at run time: its own overloads infer the state
 * from up to twelve stages written in place.
 */
const pipeOf = pipe as unknown as (name: string) => (
	...stages: readonly Readonly<Record<string, Node>>[]
) => {
	run(input: State["input"]): Promise<Output>;
};

/**
 * The steps of a use case as a pipe of `@esteira/core`, one node per step,
 * compiled once and run by each call. The engine decides which node runs and
 * keeps what each one gave; what a step does is `runStep`, as in the
 * interpreter. A node is named by its index, never by the `as` of its step,
 * which could be a name the engine reserves.
 *
 * An error of a step leaves the engine as it was thrown, and no value is
 * captured: nothing observes the run.
 */
export function compileSteps(
	useCaseName: string,
	steps: readonly Step[],
): StepsRun {
	const nodeOf = new Map<string, string>();
	const frameOf = (state: State): StepFrame =>
		state.input((name) => state[nodeOf.get(name) as string]?.result);
	const stages = steps.map((step, index): Record<string, Node> => {
		const node = `step-${index}`;
		if (typeof step.as === "string") nodeOf.set(step.as, node);
		return {
			[node]: Object.hasOwn(step, "return")
				? (state) => ({ result: frameOf(state).value(step.return) })
				: (state) => runStep(step, index, frameOf(state)),
		};
	});
	const compiled = pipeOf(useCaseName)(...stages);
	return async (frame) => (await compiled.run(frame)).result;
}
