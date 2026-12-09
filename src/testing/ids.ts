import type { IdGenerator } from "../core/runtime-scope";

/**
 * An id generator for tests: `00000000-0000-7000-8000-000000000001`, then
 * `...002`, and so on, each a valid UUID v7 form, numbered in decimal. Each
 * call of `sequentialIds()` starts its own count at 1, so two runs give the
 * same ids in the same order. Give it to one application with
 * `testApplicationOf(app, { ids: sequentialIds() })`, or to the `runtime` of
 * an application or of `withRuntime`.
 *
 * @example
 * ```ts
 * import { sequentialIds } from "@afora/core/testing";
 *
 * const next = sequentialIds();
 * next(); // "00000000-0000-7000-8000-000000000001"
 * next(); // "00000000-0000-7000-8000-000000000002"
 * ```
 */
export function sequentialIds(): IdGenerator {
	let count = 0;
	return () => {
		count += 1;
		return `00000000-0000-7000-8000-${String(count).padStart(12, "0")}`;
	};
}
