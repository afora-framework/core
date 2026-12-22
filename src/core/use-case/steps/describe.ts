import type {
	FieldDescription,
	FieldsDescription,
} from "../../application/types/application.interface";
import type { AnyView } from "../../view/types/view.interface";
import { listsOf } from "./nested";
import { isPlain } from "./references";
import type {
	StepErrorDescription,
	UseCaseStepDescription,
} from "./types/steps.interface";
import { describeViews } from "./views";

/** How a class of a step is named in the descriptor. */
export interface StepNames {
	/** The registered name of a record or entity class. */
	readonly record: (Class: unknown) => string;
	/** The registered name of an exception, or `{ core }` for one the package exports. */
	readonly error: (Class: unknown) => StepErrorDescription;
	/** The registered name of a view. */
	readonly view: (view: AnyView) => string;
	/** The fields of the `params` blueprint of a `run`. */
	readonly params: (blueprint: unknown) => FieldsDescription;
	/** The field the `returns` of a `run` is. */
	readonly returns: (field: unknown) => FieldDescription;
}

/** A copy of JSON data, so that nothing in the descriptor is shared with the declaration. */
function cloneData<Value>(value: Value): Value {
	if (Array.isArray(value)) return value.map(cloneData) as Value;
	if (isPlain(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, cloneData(item)]),
		) as Value;
	}
	return value;
}

/**
 * The steps as `describe()` gives them: the same data, with the classes of
 * `build`, `ensure.error` and `catch` by name, the function of `run` as `opaque` and
 * its `params` and `returns` by their fields.
 */
export function describeSteps(
	steps: readonly Readonly<Record<string, unknown>>[],
	names: StepNames,
): UseCaseStepDescription[] {
	return steps.map((step) => {
		const { return: returned, ...rest } = step;
		const copy = cloneData(rest) as Record<string, unknown>;
		if (returned !== undefined) {
			copy.return = cloneData(describeViews(returned, names.view));
		}
		if (Object.hasOwn(step, "build")) copy.build = names.record(step.build);
		if (Object.hasOwn(step, "ensure")) copy.error = names.error(step.error);
		if (isPlain(step.catch)) {
			copy.catch = Object.fromEntries(
				Object.entries(step.catch as object).map(([name, Target]) => [
					name,
					names.error(Target),
				]),
			);
		}
		if (Object.hasOwn(step, "run")) {
			copy.fn = { kind: "opaque" };
			if (step.params !== undefined) copy.params = names.params(step.params);
			if (step.returns !== undefined) {
				copy.returns = names.returns(step.returns);
			}
		}
		for (const [path, nested] of listsOf(step)) {
			let holder = copy as Record<string | number, unknown>;
			for (const key of path.slice(0, -1)) {
				holder = holder[key] as Record<string | number, unknown>;
			}
			holder[path.at(-1) as string] = describeSteps(nested, names);
		}
		return copy as unknown as UseCaseStepDescription;
	});
}
