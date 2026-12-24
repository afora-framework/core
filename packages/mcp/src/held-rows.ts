import { everyStepOf } from "@afora/codegen";

/** The rows the steps of the use case `name` hold (`lock` of a `find`), one line each, at any depth; a value written as one holds none. */
export const lockLines = (name: string, implementation: unknown): string[] =>
	everyStepOf(implementation).flatMap(({ step }) =>
		step.lock === true && typeof step.find === "string"
			? [`lock: ${name} holds the row of ${step.find}`]
			: [],
	);
