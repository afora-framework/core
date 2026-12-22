import { runStep, type Step, type StepFrame } from "./actions";
import { evaluateExpression } from "./expression";
import { isPlain } from "./references";
import type { StepExpression } from "./types/expression.interface";

/** What a step gave, in an object: a promise that resolves with a record would call a `then` of it. */
export interface StepOutput {
	readonly result: unknown;
}

/** What the step that binds a name gave; `undefined` until that step ran. */
export type Bound = (name: string) => StepOutput | undefined;

/**
 * Where a step is: its index in the list of the use case, then, for a step of
 * a nested list, the field that holds the list and its index in it, and so on.
 */
export type StepPosition = readonly [number, ...(string | number)[]];

/** One call of a use case made of steps, shared by the lists nested in its steps. */
export interface StepsCall {
	/** What a step reads: the entry of the use case and the names bound so far. */
	readonly frame: StepFrame;
	/** The names bound so far, with what each step gave. */
	readonly names: Map<string, StepOutput>;
	/** What the `return` that ended the use case gave; `undefined` while it goes on. */
	returned: StepOutput | undefined;
}

/** A new call; `frameOf` makes what a step reads, from what gives the value bound to a name. */
export function stepsCallOf(frameOf: (bound: Bound) => StepFrame): StepsCall {
	const names = new Map<string, StepOutput>();
	return {
		frame: frameOf((name) => names.get(name)),
		names,
		returned: undefined,
	};
}

const NOTHING: StepOutput = Object.freeze({ result: undefined });

/**
 * The list a `cases` step runs for `value`, and where it is; `undefined` when
 * it has none for it. A text is the name of a case, and a number or a boolean
 * is the case written as it is in JSON.
 */
function caseOf(
	step: Step,
	value: unknown,
): readonly [path: readonly string[], steps: readonly Step[]] | undefined {
	const listAt = (field: string) =>
		step[field] === undefined
			? undefined
			: ([[field], step[field] as readonly Step[]] as const);
	if (!isPlain(step.of)) {
		return listAt(value === undefined || value === null ? "absent" : "present");
	}
	const name =
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
			? String(value)
			: undefined;
	return name !== undefined && Object.hasOwn(step.of, name)
		? [["of", name], step.of[name] as readonly Step[]]
		: listAt("default");
}

/**
 * Runs the step at `position` in `call`: every step of every list goes
 * through here, once per time it runs, whatever walks the list (the loop of
 * `runSteps` for the interpreter and for a nested list, a node of
 * `@esteira/core` for the engine). It gives what the step gave, binds its
 * `as`, and records the `return` that ends the use case, after which no step
 * of the call runs, in this list or in the ones around it. A step whose `when`
 * does not hold binds `undefined`; one with lists runs the one it chooses.
 *
 * What belongs to a step as a whole goes here, around `runStep`, and not in
 * what walks the list: a span per step (outermost, so that it sees a step
 * that was skipped), then what an error of the step becomes and running it
 * again. What a kind of step does goes in `runStep`. The check of
 * `call.returned` stays ahead of all of it: the engine still visits the steps
 * after a `return`, and nothing may be recorded for a step that never ran.
 */
export async function enterStep(
	step: Step,
	position: StepPosition,
	call: StepsCall,
): Promise<StepOutput> {
	if (call.returned) return call.returned;
	const { value } = call.frame;
	if (
		step.when !== undefined &&
		evaluateExpression(step.when as StepExpression, value) !== true
	) {
		if (typeof step.as === "string") call.names.set(step.as, NOTHING);
		return NOTHING;
	}
	if (Object.hasOwn(step, "return")) {
		call.returned = { result: value(step.return) };
		return call.returned;
	}
	if (Object.hasOwn(step, "cases")) {
		const [path, steps] = caseOf(step, value(step.cases)) ?? [];
		if (path && steps) await runSteps(steps, call, [...position, ...path]);
		return NOTHING;
	}
	const output = await runStep(step, position, call.frame);
	if (typeof step.as === "string") call.names.set(step.as, output);
	return output;
}

/**
 * Runs `steps` in order, each awaited, until one ends the use case. `within`
 * is where the list is, for one nested in a step.
 */
export async function runSteps(
	steps: readonly Step[],
	call: StepsCall,
	within: StepPosition | readonly [] = [],
): Promise<void> {
	for (const [index, step] of steps.entries()) {
		if (call.returned) return;
		await enterStep(step, [...within, index] as unknown as StepPosition, call);
	}
}
