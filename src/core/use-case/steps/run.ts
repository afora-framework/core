import { callerHolds } from "../caller";
import { runStep, type Step, type StepFrame } from "./actions";
import { type Bound, type CompiledSteps, StepsEngineKey } from "./engine";
import { stepHostOf } from "./host";
import { followPath, type ParsedReference, resolveValue } from "./references";

/** What running the steps reads of the use case they belong to. */
interface Host {
	readonly input: unknown;
	readonly context: unknown;
	readonly constructor: {
		readonly useCaseName: string;
		readonly dependencies?: Readonly<Record<string, unknown>>;
		readonly steps?: readonly Step[];
		readonly [StepsEngineKey]?: CompiledSteps;
	};
}

/**
 * The `execute` of a use case declared with `steps`: runs them in order, each
 * awaited, over the dependencies `execute` resolved, so that scope, events and
 * trace frames work as in a hand-written `execute`. The wrapper of the
 * constructor validates the response `return` gives. A list made by `stepsOf`
 * runs on its engine, over the same frame and the same `runStep`; the `steps`
 * a subclass declares in its place are interpreted.
 */
export async function executeSteps(
	this: Host,
	dependencies: Readonly<Record<string, unknown>> = {},
): Promise<unknown> {
	const {
		useCaseName,
		steps = [],
		[StepsEngineKey]: compiled,
	} = this.constructor;
	const host = stepHostOf(this);
	const frameOf = (bound: Bound): StepFrame => {
		const lookup = ({ root, path }: ParsedReference): unknown => {
			if (root === "input") return followPath(this.input, path);
			if (root === "context") return followPath(this.context, path);
			if (root === "env")
				return followPath(dependencies[path[0] as string], path.slice(1));
			const named = bound(root);
			// A name a step binds before wins, as a use case may call a delivery of its own.
			if (root === "delivery" && named === undefined)
				return followPath(host?.delivery, path);
			return followPath(named?.result, path);
		};
		return {
			useCaseName,
			context: this.context,
			dependencies,
			declared: this.constructor.dependencies,
			value: (raw) => resolveValue(raw, lookup),
			enqueue: host?.enqueue,
			holds: (scope) => callerHolds(this, scope),
		};
	};
	if (compiled?.steps === steps) return compiled.run(frameOf);

	const named = new Map<string, { readonly result: unknown }>();
	const frame = frameOf((name) => named.get(name));
	for (const [index, step] of steps.entries()) {
		if (Object.hasOwn(step, "return")) return frame.value(step.return);
		const output = await runStep(step, index, frame);
		if (typeof step.as === "string") named.set(step.as, output);
	}
	return undefined;
}

/** The steps a use case class interprets; `undefined` when its `execute` is hand-written. */
export function interpretedStepsOf(
	UseCase: unknown,
): readonly Readonly<Record<string, unknown>>[] | undefined {
	const Declared = UseCase as {
		readonly prototype: { readonly execute: unknown };
		readonly steps?: readonly Step[];
	};
	return Declared.prototype.execute === executeSteps
		? Declared.steps
		: undefined;
}
