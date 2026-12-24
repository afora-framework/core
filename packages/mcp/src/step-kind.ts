/**
 * The repository a step creates in, by the name of the dependency. An
 * `increment` has a `create` too, which is the entity it makes when the id
 * holds none, and not the kind of the step.
 */
export const createIn = (
	step: Readonly<Record<string, unknown>>,
): string | undefined =>
	typeof step.create === "string" && step.increment === undefined
		? step.create
		: undefined;
