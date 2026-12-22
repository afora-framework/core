import { ExceptionLayers } from "../../exception/enums/exception-layers";
import { guard } from "../../exception/guard";
import { invalidStepOf, type Step, type StepFrame } from "./actions";
import { attemptStep } from "./attempts";
import { evaluateExpression } from "./expression";
import { isPlain } from "./references";
import { spanOfStep } from "./span";
import type { StepExpression } from "./types/expression.interface";
import { returnedValue } from "./views";

/** What a step gave, in an object: a promise that resolves with a record would call a `then` of it. */
export interface StepOutput {
	readonly result: unknown;
	/** Its declaration says that it does nothing this time. */
	readonly skipped?: true;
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
	/** The names bound so far by the steps of this call, without those of the call it is a child of. */
	readonly names: Map<string, StepOutput>;
	/** What the `return` that ended the use case gave; `undefined` while it goes on. One for a call and its children. */
	returned: StepOutput | undefined;
	/**
	 * A call for steps that run in a scope of their own: they read the names of
	 * this one, and what they bind is not seen in it. One per item of an `each`.
	 */
	child(): StepsCall;
}

/** A new call; `frameOf` makes what a step reads, from what gives the value bound to a name. */
export function stepsCallOf(frameOf: (bound: Bound) => StepFrame): StepsCall {
	let returned: StepOutput | undefined;
	const callIn = (around: Bound): StepsCall => {
		const names = new Map<string, StepOutput>();
		const bound: Bound = (name) => names.get(name) ?? around(name);
		return {
			frame: frameOf(bound),
			names,
			get returned() {
				return returned;
			},
			set returned(output) {
				returned = output;
			},
			child: () => callIn(bound),
		};
	};
	return callIn(() => undefined);
}

const NOTHING: StepOutput = Object.freeze({ result: undefined });
/** What a step whose `when` does not hold gives. */
const SKIPPED: StepOutput = Object.freeze({ result: undefined, skipped: true });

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
 * does not hold binds `undefined`; one with lists runs the one it chooses, or
 * runs it once per item, and then each run of a nested step passes here too.
 *
 * What belongs to a step as a whole goes here, around `runStep`, and not in
 * what walks the list: a span per step (outermost, so that it sees a step
 * that was skipped), then what an error of the step becomes and running it
 * again (`attemptStep`). What a kind of step does goes in `runStep`. The check of
 * `call.returned` stays ahead of all of it: the engine still visits the steps
 * after a `return`, and nothing may be recorded for a step that never ran.
 */
export async function enterStep(
	step: Step,
	position: StepPosition,
	call: StepsCall,
): Promise<StepOutput> {
	if (call.returned) return call.returned;
	const { trace } = call.frame;
	if (trace === undefined) return performStep(step, position, call);
	const [name, attributes] = spanOfStep(step, position, call.frame.useCaseName);
	return trace(
		name,
		attributes,
		() => performStep(step, position, call),
		(output) => output.skipped === true,
	);
}

/** What `enterStep` does, inside the span of the step. */
async function performStep(
	step: Step,
	position: StepPosition,
	call: StepsCall,
): Promise<StepOutput> {
	const { value } = call.frame;
	if (
		step.when !== undefined &&
		evaluateExpression(step.when as StepExpression, value) !== true
	) {
		if (typeof step.as === "string") call.names.set(step.as, SKIPPED);
		return SKIPPED;
	}
	if (Object.hasOwn(step, "return")) {
		call.returned = { result: returnedValue(step.return, value) };
		return call.returned;
	}
	if (Object.hasOwn(step, "cases")) {
		const [path, steps] = caseOf(step, value(step.cases)) ?? [];
		if (path && steps) await runSteps(steps, call, [...position, ...path]);
		return NOTHING;
	}
	const output = Object.hasOwn(step, "each")
		? await runEach(step, position, call)
		: await attemptStep(step, position, call.frame);
	if (typeof step.as === "string") call.names.set(step.as, output);
	return output;
}

/**
 * Runs the steps of an `each` once per item, one at a time and in order, over
 * the items the list has when it starts, and gives what `collect` found in
 * each run, without the `undefined` ones. A `return` in it ends the use case,
 * and an error the runs after it: what the items before did stays done, unless
 * a transaction undoes it. The error keeps its class and its details, with a
 * frame in its trace that has the step and the item.
 */
async function runEach(
	step: Step,
	position: StepPosition,
	call: StepsCall,
): Promise<StepOutput> {
	const { value, useCaseName } = call.frame;
	const list = value(step.each);
	const invalid = invalidStepOf(useCaseName, position);
	if (!Array.isArray(list)) invalid("each must reference a list.");
	const items = [...(list as unknown[])];
	const limit = step.limit as number | undefined;
	if (limit !== undefined && items.length > limit) {
		invalid(
			`each has ${items.length} items, and its limit is ${limit}.`,
			"limit_exceeded",
		);
	}
	const collected: unknown[] = [];
	for (const [index, item] of items.entries()) {
		const iteration = call.child();
		iteration.names.set(step.item as string, { result: item });
		await guard(
			{
				layer: ExceptionLayers.UseCase,
				source: `${useCaseName} (step ${position.join("/")}, item ${index})`,
			},
			() =>
				runSteps(step.steps as readonly Step[], iteration, [
					...position,
					"steps",
				]),
		);
		if (call.returned) return NOTHING;
		const found =
			step.collect === undefined
				? undefined
				: iteration.frame.value(step.collect);
		if (found !== undefined) collected.push(found);
	}
	return { result: collected };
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
