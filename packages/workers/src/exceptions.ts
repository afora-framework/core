import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * The options of `workerOf` are not valid: an app without `fetch`, or a
 * `startTimeoutMs` that is not an integer from 1 to 2147483647.
 */
export const InvalidWorkerOptions = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidWorkerOptions",
	message: ({ reason }: { readonly reason: string }) => `workerOf: ${reason}`,
});
