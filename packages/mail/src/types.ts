/**
 * An address: `"ana@example.com"`, or `{ name, address }` for one with a
 * display name. The address is checked with the Std `email` property, so
 * it is trimmed and lowercased.
 */
export type MailAddress =
	| string
	| { readonly name?: string; readonly address: string };

/** One address or a list of them. */
export type MailAddresses = MailAddress | readonly MailAddress[];

/** A file sent with a message. */
export interface MailAttachment {
	/** The name the recipient sees. */
	readonly filename: string;
	/** The bytes, or a string: text in UTF-8, or base64 when `encoding` is `"base64"`. */
	readonly content: Uint8Array | string;
	/** How a string `content` is written; `"utf8"` by default. */
	readonly encoding?: "utf8" | "base64";
	/** Its media type, `type/subtype`; `application/octet-stream` by default. */
	readonly contentType?: string;
}

/** A message to send. */
export interface MailMessage {
	/** The sender; the service's default sender when absent. */
	readonly from?: MailAddress;
	readonly to: MailAddresses;
	readonly cc?: MailAddresses;
	/** Recipients that receive the message and are never written in it. */
	readonly bcc?: MailAddresses;
	readonly replyTo?: MailAddresses;
	readonly subject: string;
	/** The plain text body, always sent. */
	readonly text: string;
	/** An HTML body, sent as an alternative to `text`. */
	readonly html?: string;
	readonly attachments?: readonly MailAttachment[];
	/**
	 * Other headers, by name. `From`, `To`, `Cc`, `Bcc`, `Reply-To`,
	 * `Subject`, `Date`, `Message-ID`, `MIME-Version`, `Sender`,
	 * `Return-Path` and `Content-*` are refused: they have fields, or the
	 * service writes them.
	 */
	readonly headers?: Readonly<Record<string, string>>;
}

/** What a send gives: the id of the message. */
export interface MailResult {
	readonly id: string;
}

/**
 * A mail service: `send` checks the message, sends it and gives its id.
 * An invalid message throws `InvalidMail` before anything is sent; a
 * refusal of the server throws `MailRejected`; a connection that fails
 * throws `MailTransportFailed`.
 */
export interface MailService {
	send(message: MailMessage): Promise<MailResult>;
}

/** The limits of the checks before sending. */
export interface MailLimits {
	/** Recipients in `to`, `cc` and `bcc` together; 50 by default. */
	readonly maxRecipients: number;
	/** Attachments of one message; 10 by default. */
	readonly maxAttachments: number;
	/** Bytes of all the attachments of one message together; 10 MiB by default. */
	readonly maxAttachmentBytes: number;
	/** Bytes of `text` and `html` together, in UTF-8; 10 MiB by default. */
	readonly maxBodyBytes: number;
}

/** An address as checked: lowercased, with its display name when it has one. */
export interface CheckedAddress {
	readonly name?: string;
	readonly address: string;
}

/** An attachment as checked: bytes and a media type. */
export interface CheckedAttachment {
	readonly filename: string;
	readonly content: Uint8Array;
	readonly contentType: string;
}

/** A message that passed the checks, with every list made a list. */
export interface CheckedMail {
	readonly from: CheckedAddress;
	readonly to: readonly CheckedAddress[];
	readonly cc: readonly CheckedAddress[];
	readonly bcc: readonly CheckedAddress[];
	readonly replyTo: readonly CheckedAddress[];
	readonly subject: string;
	readonly text: string;
	readonly html?: string;
	readonly attachments: readonly CheckedAttachment[];
	readonly headers: readonly (readonly [name: string, value: string])[];
}

/** What a check refuses. */
export type MailIssueCode =
	| "invalid_type"
	| "line_break"
	| "invalid_address"
	| "missing_recipient"
	| "missing_sender"
	| "invalid_header_name"
	| "reserved_header"
	| "duplicate_header"
	| "too_many_recipients"
	| "too_many_attachments"
	| "attachments_too_large"
	| "body_too_large"
	| "invalid_content_type"
	| "invalid_base64"
	| "too_long";

/** One reason a message is refused, with where in the message. */
export interface MailIssue {
	readonly code: MailIssueCode;
	readonly path: readonly (string | number)[];
	readonly message: string;
}
