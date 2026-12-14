import { ExceptionLayers, exceptionOf } from "@afora/core";
import type { MailIssue } from "./types";

/**
 * The message failed its checks before anything was sent: a line break or
 * NUL in a header, an address the `email` property rejects, a reserved
 * header, more recipients or attachments than the limits. `issues` says
 * each, with its path.
 */
export const InvalidMail = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidMail",
	message: ({ issues }: { readonly issues: readonly MailIssue[] }) =>
		issues.length === 1
			? `The message is invalid: ${issues[0]?.message}`
			: `The message is invalid: ${issues.length} issues.`,
});

/**
 * The server refused the message, a recipient or the sender. `code` is
 * the SMTP reply code (a 4xx is temporary, a 5xx permanent) and `reply`
 * what the server said, when it said something.
 */
export const MailRejected = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "MailRejected",
	message: ({
		code,
	}: {
		readonly service: string;
		readonly code: number;
		readonly reply?: string;
		readonly recipient?: string;
	}) => `The mail server refused the message (${code}).`,
});

/**
 * The message could not be delivered to the server: the connection failed
 * or timed out, TLS could not be set up (or the certificate was not
 * trusted), the server answered out of the protocol, or the runtime has no
 * sockets. `reason` says which; `cause` carries the error underneath.
 */
export const MailTransportFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "MailTransportFailed",
	message: ({
		reason,
	}: {
		readonly service: string;
		readonly reason: string;
	}) => reason,
});

/** A mail service was given options it cannot use; `reason` says which. */
export const InvalidMailOptions = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidMailOptions",
	message: ({ reason }: { readonly reason: string }) => reason,
});
