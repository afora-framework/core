/**
 * `@afora/mail`: the contract of a mail service, independent of the way it
 * is sent. `Mail` is the service a use case declares; `mailServiceOf`
 * makes a service from the code that delivers a message, after the checks
 * of `checkMail`. The in-memory service and the contract test kit are in
 * `@afora/mail/testing`; the SMTP adapter is in `@afora/mail/smtp`.
 */
export { MailMessageBlueprint, MailResultBlueprint } from "./blueprints";
export {
	checkedMailOf,
	checkMail,
	DEFAULT_MAIL_LIMITS,
	type MailCheck,
	type MailCheckOptions,
	RESERVED_HEADERS,
} from "./checks";
export {
	InvalidMail,
	InvalidMailOptions,
	MailRejected,
	MailTransportFailed,
} from "./exceptions";
export { renderMail } from "./mime";
export {
	Mail,
	type MailDelivery,
	type MailServiceSettings,
	mailServiceOf,
} from "./service";
export type {
	CheckedAddress,
	CheckedAttachment,
	CheckedMail,
	MailAddress,
	MailAddresses,
	MailAttachment,
	MailIssue,
	MailIssueCode,
	MailLimits,
	MailMessage,
	MailResult,
	MailService,
} from "./types";
