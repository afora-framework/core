import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/** `outputOf`, an operation patch or a stage got something it cannot use; `details.reason` says what. */
export const InvalidOutputStage = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidOutputStage",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * The caller did not sign in with a second factor: an `access` with
 * `secondFactor`. A 403.
 * Here, and not with those of the use case, since no step runs it: the bundle
 * of `@afora/core/steps` does not carry it.
 */
export const SecondFactorRequired = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "SecondFactorRequired",
	message: "This operation needs a sign-in with a second factor.",
});

/** Two operations of an output share an id. */
export const DuplicateOperation = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "DuplicateOperation",
	message: ({ id }: { readonly id: string }) =>
		`The operation "${id}" is declared twice.`,
});

/**
 * A use case chose, with `withStatus`, a status its route does not declare
 * (neither its status nor one of its `statuses`): the HTTP sink answers a
 * 500 whose detail is masked, never the undeclared status.
 */
export const UndeclaredStatus = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "UndeclaredStatus",
	message: ({
		status,
		statuses,
	}: {
		readonly status: number;
		readonly statuses: readonly number[];
	}) =>
		`The status ${status} is not declared by the route (${statuses.join(", ")}): add it to route.statuses.`,
});

/**
 * An operation that declares its `access` was called without an
 * authenticated caller: no credentials, or ones that were not accepted. A
 * 401.
 */
export const Unauthenticated = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "Unauthenticated",
	message: "Authentication is required.",
});

/**
 * The caller is authenticated but may not call the operation: it lacks a
 * scope the `access` of the operation asks for (`details.reason` is
 * `"scope"`, with the missing `scopes`), the call names no tenant to hold it
 * in, or a use case it runs would work in another one than the one checked
 * (`"tenant"`), or is not the owner (`"owner"`), or
 * nothing says whose count a `limits` of the operation is (`"limit"`), or is
 * an API key that asks for another one, or for the sessions of a person
 * (`"apiKey"`), or calls with no session to keep (`"session"`). A 403.
 */
export const Forbidden = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "Forbidden",
	message: (_details: {
		readonly reason:
			| "scope"
			| "owner"
			| "tenant"
			| "limit"
			| "flag"
			| "apiKey"
			| "session";
		readonly scopes?: readonly string[];
	}) => "The caller may not do this.",
});

/**
 * The flag that the `access` of an operation asks for could not be read, so
 * the call is refused. A 503: it can be sent again later. The message never
 * says which flag.
 */
export const FlagUnavailable = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "FlagUnavailable",
	message: "This cannot be done right now: try again later.",
});

/** An idempotency key that cannot be one: empty, too long, or too short for a caller nobody authenticated. A 400. */
export const InvalidIdempotencyKey = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidIdempotencyKey",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** An idempotency key was sent before with another input or context. A 422. */
export const IdempotencyKeyReused = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "IdempotencyKeyReused",
	message:
		"This idempotency key was sent with another input: use a new key for a new call.",
});

/** The call that holds an idempotency key has not ended. A 409: the same call can be sent again later. */
export const IdempotencyKeyInUse = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "IdempotencyKeyInUse",
	message:
		"A call with this idempotency key is still running: send it again later, with the same key.",
});

/**
 * A webhook request whose signature is missing, malformed, expired or wrong
 * (401, unless the output `statuses` say otherwise). The message never says
 * which: `details.reason` does, and reaches the caller only in the `trace`
 * of a `debug` problem, so a sender cannot probe which check failed.
 */
export const InvalidWebhookSignature = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidWebhookSignature",
	message: (_: { readonly scheme: string; readonly reason: string }) =>
		"The webhook signature is missing, invalid or expired.",
});

/** None of the variables that hold a webhook secret is set (500: configuration). */
export const WebhookSecretMissing = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "WebhookSecretMissing",
	message: ({ variables }: { readonly variables: readonly string[] }) =>
		`No webhook secret is set (${variables.join(", ")}).`,
});
