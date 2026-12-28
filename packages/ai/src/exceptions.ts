import { ExceptionLayers, exceptionOf } from "@afora/core";
import type { ModelIssue, ModelUsage } from "./types";

/** A model or a call was given what it cannot use; `reason` says what. */
export const InvalidModelDeclaration = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidModelDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** A call asked for an alias the application did not declare. */
export const UnknownModel = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "UnknownModel",
	message: ({ alias }: { readonly alias: string }) =>
		`The model "${alias}" is not declared.`,
});

/** The provider cannot take the schema of the output; `reason` says why. */
export const InvalidModelSchema = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidModelSchema",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** The answer does not pass the output; `issues` say where, never the values. */
export const ModelOutputInvalid = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelOutputInvalid",
	message: (_details: {
		readonly issues: readonly ModelIssue[];
		readonly usage: ModelUsage;
	}) => "The answer of the model does not pass the output.",
});

/** The model refused to answer. */
export const ModelRefused = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelRefused",
	message: "The model refused to answer.",
});

/** The answer was cut at the limit of output tokens; `usage` is what the call spent. */
export const ModelAnswerCut = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelAnswerCut",
	message: (_details: { readonly usage: ModelUsage }) =>
		"The answer of the model was cut at its limit of tokens.",
});

/**
 * The tool loop made all the requests it may (`limits.turns`) and the model
 * still asked for tools, which were not run; `usage` is what the call spent.
 */
export const ModelTurnsReached = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelTurnsReached",
	message: ({
		turns,
	}: {
		readonly turns: number;
		readonly usage: ModelUsage;
	}) => `The model did not finish in ${turns} requests.`,
});

/**
 * The caller reached a limit of calls or of tokens: a 429. `resetsAt` is when
 * the window ends, in epoch milliseconds, and `retryAfter` the seconds until
 * then. Nothing of what was spent.
 */
export const ModelLimitReached = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelLimitReached",
	message: (_details: {
		readonly limit: "calls" | "tokens";
		readonly resetsAt: number;
		readonly retryAfter: number;
	}) => "The limit of the model was reached: try again later.",
});

/**
 * The provider could not be reached or answered with an error. `status` is the
 * HTTP status when there was one, and `code` a short code; never the body, a
 * header, a prompt or an answer.
 */
export const ModelTransportFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelTransportFailed",
	message: ({ code }: { readonly code: string; readonly status?: number }) =>
		`The request to the model failed (${code}).`,
});

/** The call was aborted by its `signal`. */
export const ModelAborted = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelAborted",
	message: "The call to the model was aborted.",
});
