import { Exception } from "./exception";

/**
 * Whether `error` is, or passed up from, the `CallAborted` of a use case:
 * what its caller asked for, which a log and a span do not count as a
 * failure. By name, so that neither loads the use cases. @internal
 */
export const isAbortedCall = (error: unknown): boolean =>
	error instanceof Exception && error.origin.name === "CallAborted";
