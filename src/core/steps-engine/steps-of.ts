import { StepsEngineKey } from "../use-case/steps/engine";
import type {
	StepHandler,
	UseCaseStep,
} from "../use-case/steps/types/steps.interface";
import { compileSteps } from "./steps-engine";

/** The fields of a step that name a dependency, or an action of one. */
type DependencyField =
	| "find"
	| "create"
	| "update"
	| "delete"
	| "restore"
	| "increment"
	| "patch"
	| "patchMany"
	| "incrementMany"
	| "deleteMany"
	| "call"
	| "service";

/** Those of `Step`: the `create` of an `increment` is a value. */
type NamesDependency<Step> = Step extends { readonly increment: unknown }
	? Exclude<DependencyField, "create">
	: DependencyField;

type AnyDependency<Step> = Step extends unknown
	? {
			readonly [Field in keyof Step]: Field extends NamesDependency<Step>
				? string
				: Field extends "present" | "absent" | "default"
					? readonly AnyStep[] | undefined
					: Field extends "of"
						? { readonly [value: string]: readonly AnyStep[] } | undefined
						: Field extends "steps" | "try"
							? readonly AnyStep[]
							: Field extends "catch"
								? AnyCatch<Step[Field]>
								: Step[Field];
		}
	: never;

/** The `catch` of a step: that of a `try` holds steps. */
type AnyCatch<Catch> = Catch extends readonly StepHandler[]
	? readonly (Omit<StepHandler, "steps"> & {
			readonly steps: readonly AnyStep[];
		})[]
	: Catch;

/**
 * A step of any use case: its dependencies are not known here, so `useCaseOf`
 * checks the names of dependencies and actions when it takes the list.
 */
type AnyStep = AnyDependency<UseCaseStep>;

/**
 * The steps of a use case, to run on the step engine (`@esteira/core`)
 * instead of the interpreter of `@afora/core`. It gives a list with the same
 * steps, so `useCaseOf` and `implementationOf` check it, type it
 * (`strictSteps` included) and describe it as they do a plain one, and the
 * use case answers the same: results, errors, events and spans.
 *
 * The choice belongs to that list: nothing is registered, and a copy of it
 * (`[...steps]`) is a plain list again.
 *
 * @example
 * ```ts
 * import { blueprintOf, useCaseOf } from "@afora/core";
 * import { stepsOf } from "@afora/core/steps";
 *
 * class Greet extends useCaseOf({
 * 	name: "Greet",
 * 	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
 * 	response: blueprintOf((ctx) => ({ name: ctx.string })),
 * 	strictSteps: true,
 * 	steps: stepsOf([{ return: { name: "$input.name" } }]),
 * }) {}
 *
 * const { name } = await Greet.run({ name: "Ana" });
 * ```
 */
export function stepsOf<const Steps extends readonly AnyStep[]>(
	steps: Steps,
): Steps {
	// What is not a list is for `useCaseOf` to refuse, as it does without `stepsOf`.
	if (!Array.isArray(steps)) return steps;
	const list = [...steps];
	Object.defineProperty(list, StepsEngineKey, { value: compileSteps });
	return Object.freeze(list) as unknown as Steps;
}
