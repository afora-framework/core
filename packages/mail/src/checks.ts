import { Email } from "@afora/core";
import { InvalidMail } from "./exceptions";
import type {
	CheckedAddress,
	CheckedAttachment,
	CheckedMail,
	MailAddress,
	MailIssue,
	MailIssueCode,
	MailLimits,
	MailMessage,
} from "./types";

/** The limits of the checks when a service sets none. */
export const DEFAULT_MAIL_LIMITS: MailLimits = Object.freeze({
	maxRecipients: 50,
	maxAttachments: 10,
	maxAttachmentBytes: 10 * 1024 * 1024,
	maxBodyBytes: 10 * 1024 * 1024,
});

/**
 * Headers a message may not set: each has its field, or the service writes
 * it. `Content-*` is refused too, by prefix.
 */
export const RESERVED_HEADERS: readonly string[] = Object.freeze([
	"from",
	"to",
	"cc",
	"bcc",
	"reply-to",
	"subject",
	"date",
	"message-id",
	"mime-version",
	"sender",
	"return-path",
]);

/** What {@link checkMail} takes besides the message. */
export interface MailCheckOptions {
	/** The sender when the message gives none. */
	readonly from?: MailAddress;
	/** The limits; {@link DEFAULT_MAIL_LIMITS} for those not given. */
	readonly limits?: Partial<MailLimits>;
}

/** What {@link checkMail} gives: the checked message, or every issue found. */
export type MailCheck =
	| { readonly value: CheckedMail; readonly issues?: undefined }
	| { readonly value?: undefined; readonly issues: readonly MailIssue[] };

/** CR, LF or NUL: what turns a header into two. */
const LINE_BREAK = /[\r\n\0]/;
/**
 * What an address may carry once the Std `email` property took it:
 * printable ASCII with no space and no quote. The property also takes a
 * quoted local part (`"a> b"@example.com`), with spaces, angle brackets,
 * control characters and non-ASCII inside: written as is in `MAIL FROM:<>`,
 * `RCPT TO:<>` and the headers, it would end the path early for a server
 * that reads up to the first `>` and put 8-bit text in a header.
 */
const SAFE_ADDRESS = /^[!#-;=?-~]+$/;
/** A header name of RFC 5322: printable ASCII but the colon, no space. */
const HEADER_NAME = /^[!-9;-~]+$/;
/** A media type `type/subtype`, without parameters. */
const CONTENT_TYPE =
	/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** RFC 5322 allows 998 characters a line: a value of a header stays under it with its name. */
const MAX_LINE = 900;
const MAX_NAME = 256;
const MAX_FILENAME = 255;

const encoder = new TextEncoder();

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The bytes of `text` in UTF-8, counted without encoding it. */
function byteLengthOf(text: string): number {
	let bytes = 0;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x80) bytes += 1;
		else if (code < 0x800) bytes += 2;
		else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
			const next = text.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4;
				i++;
			} else bytes += 3;
		} else bytes += 3;
	}
	return bytes;
}

/** The bytes of base64 `text`, or `undefined` when it is not base64. */
function bytesOfBase64(text: string): Uint8Array | undefined {
	const clean = text.replace(/[\t\r\n ]/g, "");
	if (clean.length % 4 !== 0 || !BASE64.test(clean)) return undefined;
	const binary = atob(clean);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * Checks a message before it is sent, with no side effect: every header,
 * address and attachment name with CR, LF or NUL, every address the Std
 * `email` property rejects, reserved or malformed headers, recipients and
 * attachments over the limits. Gives the checked message (addresses
 * trimmed and lowercased, lists made lists, attachments as bytes), or all
 * the issues found. Every mail service made with `mailServiceOf` runs it
 * before its own code.
 */
export function checkMail(
	message: MailMessage,
	options: MailCheckOptions = {},
): MailCheck {
	const limits = { ...DEFAULT_MAIL_LIMITS, ...options.limits };
	const issues: MailIssue[] = [];
	const issue = (
		code: MailIssueCode,
		path: readonly (string | number)[],
		text: string,
	) => {
		issues.push({ code, path, message: text });
	};
	const where = (path: readonly (string | number)[]) =>
		path.length === 0 ? "the message" : path.join(".");

	if (!isObject(message)) {
		issue("invalid_type", [], "Expected the message to be an object.");
		return { issues };
	}

	/** A string with no CR, LF or NUL, at most `max` characters. */
	const line = (
		value: unknown,
		path: readonly (string | number)[],
		max: number,
	): string | undefined => {
		if (typeof value !== "string") {
			issue("invalid_type", path, `Expected ${where(path)} to be a string.`);
			return undefined;
		}
		if (LINE_BREAK.test(value)) {
			issue(
				"line_break",
				path,
				`${where(path)} has a line break or NUL, which would start another header.`,
			);
			return undefined;
		}
		if (value.length > max) {
			issue(
				"too_long",
				path,
				`${where(path)} has more than ${max} characters.`,
			);
			return undefined;
		}
		return value;
	};

	const address = (
		value: unknown,
		path: readonly (string | number)[],
	): CheckedAddress | undefined => {
		let name: string | undefined;
		let raw: unknown = value;
		if (isObject(value)) {
			raw = value.address;
			if (value.name !== undefined) {
				name = line(value.name, [...path, "name"], MAX_NAME);
				if (name === undefined) return undefined;
			}
			path = [...path, "address"];
		}
		const text = line(raw, path, 254);
		if (text === undefined) return undefined;
		const parsed = Email.safeParse(text);
		if (parsed.issues || !SAFE_ADDRESS.test(parsed.value as string)) {
			issue("invalid_address", path, `${where(path)} is not an email address.`);
			return undefined;
		}
		const checked = parsed.value as string;
		return name === undefined || name.trim() === ""
			? { address: checked }
			: { name: name.trim(), address: checked };
	};

	const addresses = (
		value: unknown,
		key: string,
	): CheckedAddress[] | undefined => {
		if (value === undefined) return [];
		if (Array.isArray(value)) {
			const list: CheckedAddress[] = [];
			value.forEach((each, index) => {
				const checked = address(each, [key, index]);
				if (checked !== undefined) list.push(checked);
			});
			return list.length === value.length ? list : undefined;
		}
		const one = address(value, [key]);
		return one === undefined ? undefined : [one];
	};

	// The sender: the message's, else the service's.
	let from: CheckedAddress | undefined;
	if (message.from !== undefined) from = address(message.from, ["from"]);
	else if (options.from !== undefined) from = address(options.from, ["from"]);
	else issue("missing_sender", ["from"], "The message has no sender.");

	const to = addresses(message.to, "to");
	const cc = addresses(message.cc, "cc");
	const bcc = addresses(message.bcc, "bcc");
	const replyTo = addresses(message.replyTo, "replyTo");
	if (message.to === undefined || (to !== undefined && to.length === 0)) {
		issue("missing_recipient", ["to"], "The message has no recipient in to.");
	}
	const recipients =
		(Array.isArray(message.to) ? message.to.length : message.to ? 1 : 0) +
		(Array.isArray(message.cc) ? message.cc.length : message.cc ? 1 : 0) +
		(Array.isArray(message.bcc) ? message.bcc.length : message.bcc ? 1 : 0);
	if (recipients > limits.maxRecipients) {
		issue(
			"too_many_recipients",
			[],
			`The message has ${recipients} recipients; the limit is ${limits.maxRecipients}.`,
		);
	}

	const subject = line(message.subject, ["subject"], MAX_LINE);
	if (typeof message.text !== "string") {
		issue("invalid_type", ["text"], "Expected text to be a string.");
	}
	if (message.html !== undefined && typeof message.html !== "string") {
		issue("invalid_type", ["html"], "Expected html to be a string.");
	}
	const bodyBytes =
		(typeof message.text === "string" ? byteLengthOf(message.text) : 0) +
		(typeof message.html === "string" ? byteLengthOf(message.html) : 0);
	if (bodyBytes > limits.maxBodyBytes) {
		issue(
			"body_too_large",
			[],
			`The text and html have ${bodyBytes} bytes; the limit is ${limits.maxBodyBytes}.`,
		);
	}

	// Headers.
	const headers: (readonly [string, string])[] = [];
	if (message.headers !== undefined) {
		if (!isObject(message.headers)) {
			issue("invalid_type", ["headers"], "Expected headers to be an object.");
		} else {
			const seen = new Set<string>();
			for (const [name, value] of Object.entries(message.headers)) {
				const path = ["headers", name];
				if (LINE_BREAK.test(name)) {
					issue(
						"line_break",
						path,
						"A header name has a line break or NUL, which would start another header.",
					);
					continue;
				}
				if (!HEADER_NAME.test(name) || name.length > 76) {
					issue(
						"invalid_header_name",
						path,
						`"${name}" is not a header name: printable ASCII with no colon or space.`,
					);
					continue;
				}
				const lower = name.toLowerCase();
				if (RESERVED_HEADERS.includes(lower) || lower.startsWith("content-")) {
					issue(
						"reserved_header",
						path,
						`The header ${name} is set by its field or by the service.`,
					);
					continue;
				}
				if (seen.has(lower)) {
					issue("duplicate_header", path, `The header ${name} is given twice.`);
					continue;
				}
				seen.add(lower);
				const checked = line(value, path, MAX_LINE);
				if (checked !== undefined) headers.push([name, checked]);
			}
		}
	}

	// Attachments.
	const attachments: CheckedAttachment[] = [];
	if (message.attachments !== undefined) {
		if (!Array.isArray(message.attachments)) {
			issue(
				"invalid_type",
				["attachments"],
				"Expected attachments to be a list.",
			);
		} else {
			if (message.attachments.length > limits.maxAttachments) {
				issue(
					"too_many_attachments",
					["attachments"],
					`The message has ${message.attachments.length} attachments; the limit is ${limits.maxAttachments}.`,
				);
			}
			let bytes = 0;
			message.attachments.forEach((each: unknown, index) => {
				const path = ["attachments", index];
				if (!isObject(each)) {
					issue("invalid_type", path, "Expected an attachment object.");
					return;
				}
				const filename = line(
					each.filename,
					[...path, "filename"],
					MAX_FILENAME,
				);
				let contentType = "application/octet-stream";
				if (each.contentType !== undefined) {
					const type = line(each.contentType, [...path, "contentType"], 255);
					if (type !== undefined && !CONTENT_TYPE.test(type)) {
						issue(
							"invalid_content_type",
							[...path, "contentType"],
							`"${type}" is not a media type type/subtype.`,
						);
					} else if (type !== undefined) contentType = type.toLowerCase();
				}
				let content: Uint8Array | undefined;
				if (each.content instanceof Uint8Array) content = each.content;
				else if (typeof each.content === "string") {
					if (each.encoding === "base64") {
						content = bytesOfBase64(each.content);
						if (content === undefined) {
							issue(
								"invalid_base64",
								[...path, "content"],
								"The content is not base64.",
							);
						}
					} else if (each.encoding === undefined || each.encoding === "utf8") {
						content = encoder.encode(each.content);
					} else {
						issue(
							"invalid_type",
							[...path, "encoding"],
							'Expected encoding to be "utf8" or "base64".',
						);
					}
				} else {
					issue(
						"invalid_type",
						[...path, "content"],
						"Expected content to be bytes or a string.",
					);
				}
				if (content !== undefined) bytes += content.byteLength;
				if (filename !== undefined && content !== undefined) {
					attachments.push({ filename, content, contentType });
				}
			});
			if (bytes > limits.maxAttachmentBytes) {
				issue(
					"attachments_too_large",
					["attachments"],
					`The attachments have ${bytes} bytes; the limit is ${limits.maxAttachmentBytes}.`,
				);
			}
		}
	}

	if (issues.length > 0) return { issues };
	return {
		value: {
			from: from as CheckedAddress,
			to: to as CheckedAddress[],
			cc: cc as CheckedAddress[],
			bcc: bcc as CheckedAddress[],
			replyTo: replyTo as CheckedAddress[],
			subject: subject as string,
			text: message.text,
			...(message.html === undefined ? {} : { html: message.html }),
			attachments,
			headers,
		},
	};
}

/**
 * The checked message, or `InvalidMail` with every issue: what
 * `mailServiceOf` runs before a service's own code.
 */
export function checkedMailOf(
	message: MailMessage,
	options: MailCheckOptions = {},
	source = "mail",
): CheckedMail {
	const checked = checkMail(message, options);
	if (checked.issues) {
		throw new InvalidMail({ source, details: { issues: checked.issues } });
	}
	return checked.value;
}
