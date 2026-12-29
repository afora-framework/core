import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";

/**
 * A step of a use case is invalid: at declaration (`useCaseOf({ steps })`),
 * or while the steps run (a `change` or `invoke` on something that is not a
 * record or has no such member, `args` that a `run`'s `params` reject, or a
 * result its `returns` does).
 * `details.index` is the position of the step.
 */
export const InvalidUseCaseStep = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidUseCaseStep",
	message: ({
		index,
		reason,
	}: {
		readonly index: number;
		readonly reason: string;
		readonly code?: string;
		/** The issues of the `args` a `run` gave its `params` (`code: "invalid_args"`), or its result its `returns` (`"invalid_result"`). */
		readonly issues?: readonly Issue[];
		/** Where in the step at `index`, as a JSON Pointer from it: inside an expression (`/ensure/and/0/eq/1`) or in a list nested in it (`/present/0`). */
		readonly pointer?: string;
	}) => `Invalid step ${index}: ${reason}`,
});

/**
 * `useCasePluginOf` or `useCaseCatalogOf` was given what cannot be a plugin
 * or a catalog: an invalid name or version, no `compile`, two plugins with
 * one name; or a plugin was called with something that is not a repository
 * or with options that are not a plain object. `source` is the plugin name.
 */
export const InvalidUseCasePlugin = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidUseCasePlugin",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid use case plugin "${source}": ${reason}.`,
});

/** A catalog has no use case plugin of that name; `source` is `catalog`. */
export const UnknownUseCasePlugin = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UnknownUseCasePlugin",
	message: ({ name }: { readonly name: string }) =>
		`No use case plugin "${name}" in the catalog.`,
});

/** The use case plugin of a catalog does not satisfy the version asked for; `source` is the plugin name. */
export const IncompatibleUseCasePlugin = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "IncompatibleUseCasePlugin",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Incompatible use case plugin "${source}": ${reason}.`,
});

/**
 * A use case plugin cannot make its use case for a repository: the
 * repository lacks an action, the entity lacks a record plugin, or an option
 * names what the entity does not have. `source` is the plugin name.
 */
export const UseCaseUnavailable = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UseCaseUnavailable",
	message: (
		{
			repository,
			reason,
		}: {
			readonly repository: string;
			readonly reason: string;
			readonly missing?: {
				readonly actions: readonly string[];
				readonly plugins: readonly string[];
			};
		},
		source,
	) =>
		`The use case "${source}" is not available for "${repository}": ${reason}.`,
});

/** What a use case made by a plugin throws for an entity it did not find, unless given another error. */
export const UseCaseEntityNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UseCaseEntityNotFound",
	message: "The entity was not found.",
});

/** What a use case made by a plugin throws for an entity that already exists, unless given another error. */
export const UseCaseEntityConflict = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UseCaseEntityConflict",
	message: "The entity already exists.",
});

/** What a use case made by a plugin throws for credentials that do not match, unless given another error. */
export const UseCaseInvalidCredentials = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UseCaseInvalidCredentials",
	message: "Invalid credentials.",
});

/**
 * A limit was reached: too many failed attempts to sign in, or too many
 * requests for a link (`attempts`), or too many calls of a use case
 * (`limits`). A 429 with `Retry-After`. `details.code` is
 * `"too_many_attempts"` or `"limit_reached"`, and `details.retryAfter` the
 * seconds until the window ends. It never says whether an account exists.
 */
export const UseCaseLimitReached = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UseCaseLimitReached",
	message: (_details: {
		readonly code: "too_many_attempts" | "limit_reached";
		readonly retryAfter: number;
	}) => "Too many calls: try again later.",
});

/**
 * The mail service failed to send a sign-in link (`emailLinkSend`), and the
 * job tries again. `details.failure` is the name of its error, and its code
 * when that is a number: the message may quote the email, which has the token
 * of the link, so it is left out, and so is the cause.
 */
export const EmailLinkNotSent = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "EmailLinkNotSent",
	message: ({ failure }: { readonly failure: string }) =>
		`The mail service did not send the sign-in link: ${failure}.`,
});

/**
 * The caller did not prove to have the email of their account: an `access`
 * with `verified`, or a `login` with it. A 403.
 */
export const EmailNotVerified = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "EmailNotVerified",
	message: "The email of this account is not verified.",
});

/**
 * The caller did not sign in with a second factor: an `access` with
 * `secondFactor`. A 403.
 */
export const SecondFactorRequired = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "SecondFactorRequired",
	message: "This operation needs a sign-in with a second factor.",
});

/**
 * The mail service failed to send a message about an account
 * (`passwordResetSend`, `emailVerifySend`), and the job tries again. As in `EmailLinkNotSent`,
 * `details.failure` is the name of its error and its numeric code, since the
 * message may quote the email, which may have a token.
 */
export const AccountEmailNotSent = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "AccountEmailNotSent",
	message: ({ failure }: { readonly failure: string }) =>
		`The mail service did not send the message about the account: ${failure}.`,
});

/**
 * An identity provider could not be asked, or answered what cannot be used
 * (`oauthStart`, `oauthCallback`, `oauthLinkStart`, `oauthLink`). A 502.
 * `details` has its host and why, in words of afora: what the provider said,
 * the code, the tokens and the secret are left out, and so is the cause.
 */
export const IdentityProviderFailed = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "IdentityProviderFailed",
	message: ({
		host,
		reason,
	}: {
		readonly host: string;
		readonly reason: string;
	}) => `The identity provider at ${host} failed: ${reason}.`,
});

/**
 * The `replace` of a call (`UseCase.run`, `app.run`, `command.run` or
 * `command.execute`) names declarations that no use case it runs declares,
 * past those it replaces: a renamed or removed dependency is not silently
 * left unreplaced. `details.replacements` names each one; `source` is the
 * use case called.
 */
export const UnusedUseCaseReplacement = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UnusedUseCaseReplacement",
	message: ({ replacements }: { readonly replacements: readonly string[] }) =>
		`No use case of the call declares ${replacements.join(", ")}: replace only what one of them declares.`,
});

/**
 * A use case read a service (see `serviceOf`) that nothing gives it: no
 * application binds the name in its `services`, and `execute` was not given a
 * value for it. `details.service` is the name of the service.
 */
export const ServiceNotBound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "ServiceNotBound",
	message: ({ service }: { readonly service: string }) =>
		`The service "${service}" is not bound: give it in the services of an application, or as an override of execute.`,
});

/**
 * A use case read a service (see `serviceOf`) before its `execute` started or
 * after it ended: a service is made when `execute` starts, so it is read
 * inside `execute`. `details.service` is the name of the service.
 */
export const ServiceOutsideExecution = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "ServiceOutsideExecution",
	message: ({ service }: { readonly service: string }) =>
		`The service "${service}" is available only while execute runs: read it inside execute.`,
});

/**
 * A use case, or a decorator of one, is declared with what it cannot use;
 * `reason` says what.
 */
export const InvalidUseCaseDeclaration = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidUseCaseDeclaration",
	message: ({ reason }: { reason: string }) => reason,
});
