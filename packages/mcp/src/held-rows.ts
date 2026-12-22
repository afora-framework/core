import { isObject } from "./receipt";

/** The rows the steps of the use case `name` hold (`lock` of a `find`), one line each, at any depth. */
export function lockLines(name: string, steps: unknown): string[] {
	if (Array.isArray(steps)) return steps.flatMap((it) => lockLines(name, it));
	if (!isObject(steps)) return [];
	return [
		...(steps.lock === true && typeof steps.find === "string"
			? [`lock: ${name} holds the row of ${steps.find}`]
			: []),
		...Object.values(steps).flatMap((value) => lockLines(name, value)),
	];
}
