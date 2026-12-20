import { runStep, type Step, type StepFrame } from "./actions";
import { stepHostOf } from "./host";
import { followPath, type ParsedReference, resolveValue } from "./references";

/** What the interpreter reads of the use case it runs for. */
interface Host {
	readonly input: unknown;
	readonly context: unknown;
	readonly constructor: {
		readonly useCaseName: string;
		readonly steps?: readonly Step[];
	};
}

/**
 * The `execute` of a use case declared with `steps`: runs them in order, each
 * awaited, over the dependencies `execute` resolved, so that scope, events and
 * trace frames work as in a hand-written `execute`. The wrapper of the
 * constructor validates the response `return` gives.
 */
export async function executeSteps(
	this: Host,
	dependencies: Readonly<Record<string, unknown>> = {},
): Promise<unknown> {
	const { useCaseName, steps = [] } = this.constructor;
	const named = new Map<string, unknown>();
	const host = stepHostOf(this);
	const lookup = ({ root, path }: ParsedReference): unknown => {
		if (root === "input") return followPath(this.input, path);
		if (root === "context") return followPath(this.context, path);
		if (root === "env")
			return followPath(dependencies[path[0] as string], path.slice(1));
		// A name a step binds before, as a use case may call a delivery of its own.
		if (root === "delivery" && !named.has(root))
			return followPath(host?.delivery, path);
		return followPath(named.get(root), path);
	};
	const value = (raw: unknown): unknown => resolveValue(raw, lookup);

	const frame: StepFrame = {
		useCaseName,
		context: this.context,
		dependencies,
		value,
		enqueue: host?.enqueue,
	};

	for (const [index, step] of steps.entries()) {
		if (Object.hasOwn(step, "return")) return value(step.return);
		const { result } = await runStep(step, index, frame);
		if (typeof step.as === "string") named.set(step.as, result);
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
