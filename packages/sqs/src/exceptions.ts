import { ExceptionLayers, exceptionOf } from "@afora/core";

/** `sqsQueue` was given what it cannot use; `reason` says what. */
export const InvalidSqsDeclaration = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidSqsDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * SQS could not be reached, or refused a request. `action` is what was asked,
 * `status` the HTTP status when there was an answer, and `detail` the error
 * code SQS gave: never its message, a credential or what a message holds.
 */
export const SqsRequestFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "SqsRequestFailed",
	message: ({
		action,
		status,
		detail,
	}: {
		readonly action: string;
		readonly status?: number;
		readonly detail?: string;
	}) =>
		`SQS failed at ${action}${detail === undefined ? "" : `: ${detail}`}${status === undefined ? "" : ` (${status})`}.`,
});
