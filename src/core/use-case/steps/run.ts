import { currentTime } from "../../clock";
import { callerHolds, callerOf } from "../caller";
import type { Step, StepFrame } from "./actions";
import { type CompiledSteps, StepsEngineKey } from "./engine";
import { evaluateExpression } from "./expression";
import { stepHostOf } from "./host";
import { type Bound, type Held, runSteps, stepsCallOf } from "./list";
import { followPath, type ParsedReference, resolveValue } from "./references";
import type { StepExpression } from "./types/expression.interface";

/** What running the steps reads of the use case they belong to. */
interface Host {
	readonly input: unknown;
	readonly context: unknown;
	readonly flags?: unknown;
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
 * runs on its engine, in the same call and through the same `enterStep`; the `steps`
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
	const startedAt = currentTime();
	let now: string | undefined;
	const frameOf = (bound: Bound, held: Held): StepFrame => {
		const inScope = () => [this.input, this.context, ...held()];
		const lookup = ({ root, path }: ParsedReference): unknown => {
			if (root === "input") return followPath(this.input, path);
			if (root === "context") return followPath(this.context, path);
			if (root === "env")
				return followPath(dependencies[path[0] as string], path.slice(1));
			// One time for the whole call, whatever runs its steps.
			if (root === "now") {
				now ??= new Date(startedAt).toISOString();
				return followPath(now, path);
			}
			const named = bound(root);
			if (root === "flags" && named === undefined)
				return followPath(this.flags, path);
			// A name a step binds before wins, as a use case may call a delivery of its own.
			if (root === "delivery" && named === undefined)
				return followPath(host?.delivery, path);
			return followPath(named?.result, path);
		};
		const value = (raw: unknown): unknown => resolveValue(raw, lookup, compute);
		const compute = (expression: StepExpression): unknown =>
			evaluateExpression(expression, value);
		return {
			useCaseName,
			context: this.context,
			dependencies,
			declared: this.constructor.dependencies,
			value,
			enqueue: host?.enqueue,
			attempt: host && ((run) => host.attempt(run, inScope)),
			retryRefusal: host?.retryRefusal,
			guarded: host && ((run) => host.guarded(run, inScope)),
			tryRefusal: host?.tryRefusal,
			trace: host?.trace,
			holds: (scope) => callerHolds(this, scope),
			caller: () => callerOf(this),
		};
	};
	const call = stepsCallOf(frameOf);
	if (compiled?.steps === steps) await compiled.run(call);
	else await runSteps(steps, call);
	return call.returned?.result;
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
