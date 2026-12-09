/**
 * The module that holds the text of the runtime of the validators: written
 * by `scripts/runtime-source.ts`, and compared with the committed one by a
 * test, so that the two never differ.
 */
export function runtimeSourceModule(runtime: string): string {
	return [
		"// Written by scripts/runtime-source.ts from runtime.ts. Do not edit.",
		"",
		"/** The text of `runtime.ts`, which `generateValidators` writes next to the validators. */",
		`export const RUNTIME_SOURCE: string = ${JSON.stringify(runtime)};`,
		"",
	].join("\n");
}
