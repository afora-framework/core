import type { CheckedAddress, CheckedMail } from "./types";

const encoder = new TextEncoder();
const CRLF = "\r\n";
/** Printable ASCII and space: what a header may carry as is. */
const PLAIN = /^[\x20-\x7e]*$/;

/** `bytes` in base64, with no `Buffer`. */
function base64Of(bytes: Uint8Array): string {
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

/** Base64 in lines of 76 characters, as MIME writes it. */
function base64Lines(bytes: Uint8Array): string {
	const text = base64Of(bytes);
	const lines: string[] = [];
	for (let i = 0; i < text.length; i += 76) lines.push(text.slice(i, i + 76));
	return lines.join(CRLF);
}

/**
 * `text` for a header: as it is when it is printable ASCII, else as
 * RFC 2047 encoded words (`=?UTF-8?B?...?=`), each under 76 characters,
 * folded on new lines. A word never splits a character.
 */
export function encodedWordsOf(text: string): string {
	if (PLAIN.test(text)) return text;
	const words: string[] = [];
	let bytes: number[] = [];
	const flush = () => {
		if (bytes.length === 0) return;
		words.push(`=?UTF-8?B?${base64Of(Uint8Array.from(bytes))}?=`);
		bytes = [];
	};
	for (const char of text) {
		const encoded = encoder.encode(char);
		// 45 bytes give 60 base64 characters: 72 with the markers.
		if (bytes.length + encoded.length > 45) flush();
		bytes.push(...encoded);
	}
	flush();
	return words.join(`${CRLF} `);
}

/** An address for a header: `"Name" <address>`, the name encoded when it is not ASCII. */
function addressHeaderOf({ name, address }: CheckedAddress): string {
	if (name === undefined) return address;
	const shown = PLAIN.test(name)
		? `"${name.replace(/[\\"]/g, "\\$&")}"`
		: encodedWordsOf(name);
	return `${shown} <${address}>`;
}

/** A list of addresses, one per folded line, so a long list keeps lines short. */
function addressListOf(list: readonly CheckedAddress[]): string {
	return list.map(addressHeaderOf).join(`,${CRLF} `);
}

const hex = (byte: number) =>
	`=${byte.toString(16).toUpperCase().padStart(2, "0")}`;

/**
 * `text` in quoted-printable (RFC 2045): line breaks kept as CRLF, every
 * byte outside printable ASCII written as `=XX`, lines under 77
 * characters with soft breaks.
 */
export function quotedPrintableOf(text: string): string {
	const lines = text.replace(/\r\n|\r|\n/g, "\n").split("\n");
	return lines
		.map((line) => {
			const bytes = encoder.encode(line);
			let out = "";
			let current = "";
			bytes.forEach((byte, index) => {
				const last = index === bytes.length - 1;
				let piece: string;
				if (byte === 0x3d) piece = hex(byte);
				else if ((byte === 0x20 || byte === 0x09) && last) piece = hex(byte);
				else if (
					(byte >= 0x21 && byte <= 0x7e) ||
					byte === 0x20 ||
					byte === 0x09
				)
					piece = String.fromCharCode(byte);
				else piece = hex(byte);
				if (current.length + piece.length > 75) {
					out += `${current}=${CRLF}`;
					current = "";
				}
				current += piece;
			});
			return out + current;
		})
		.join(CRLF);
}

/** A boundary no body can carry by chance: 24 random hex digits. */
function boundaryOf(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(12));
	return `afora-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A parameter of a header (`filename`, `name`): quoted ASCII, or RFC 2231
 * for the rest, in continuations of folded lines when it is long.
 */
function parameterOf(key: string, value: string): string {
	if (PLAIN.test(value)) return `${key}="${value.replace(/[\\"]/g, "\\$&")}"`;
	const encoded = [...encoder.encode(value)]
		.map((byte) =>
			/[A-Za-z0-9!#$&+.^_`|~-]/.test(String.fromCharCode(byte))
				? String.fromCharCode(byte)
				: `%${byte.toString(16).toUpperCase().padStart(2, "0")}`,
		)
		.join("");
	if (encoded.length <= 60) return `${key}*=UTF-8''${encoded}`;
	// RFC 2231 continuations, one per folded line, so a long name keeps lines under 998.
	const pieces: string[] = [""];
	for (const token of encoded.match(/%[0-9A-F]{2}|[^%]/g) ?? []) {
		if ((pieces[pieces.length - 1] as string).length + token.length > 60)
			pieces.push("");
		pieces[pieces.length - 1] += token;
	}
	return pieces
		.map(
			(piece, index) =>
				`${key}*${index}*=${index === 0 ? "UTF-8''" : ""}${piece}`,
		)
		.join(`;${CRLF} `);
}

/** A MIME part: its headers and its body. */
function partOf(headers: readonly string[], body: string): string {
	return `${headers.join(CRLF)}${CRLF}${CRLF}${body}`;
}

function multipartOf(subtype: string, parts: readonly string[]): string {
	const boundary = boundaryOf();
	const body = `${parts.map((part) => `--${boundary}${CRLF}${part}${CRLF}`).join("")}--${boundary}--`;
	return partOf(
		[`Content-Type: multipart/${subtype}; boundary="${boundary}"`],
		body,
	);
}

const textPartOf = (subtype: "plain" | "html", text: string) =>
	partOf(
		[
			`Content-Type: text/${subtype}; charset=utf-8`,
			"Content-Transfer-Encoding: quoted-printable",
		],
		quotedPrintableOf(text),
	);

/** The date of a message, as RFC 5322 writes it, in UTC. */
function mailDateOf(date: Date): string {
	const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
	const months = [
		"Jan",
		"Feb",
		"Mar",
		"Apr",
		"May",
		"Jun",
		"Jul",
		"Aug",
		"Sep",
		"Oct",
		"Nov",
		"Dec",
	];
	const two = (value: number) => String(value).padStart(2, "0");
	return `${days[date.getUTCDay()]}, ${two(date.getUTCDate())} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} +0000`;
}

/** A new message id: a random UUID at the domain of the sender. */
export function messageIdOf(from: CheckedAddress): string {
	const domain = from.address.slice(from.address.lastIndexOf("@") + 1);
	return `${crypto.randomUUID()}@${domain}`;
}

/**
 * The message as RFC 5322 text, MIME encoded, with CRLF line breaks and
 * only ASCII: the headers (never `Bcc`), the text, the HTML as its
 * alternative, the attachments in base64. `id` is the Message-ID without
 * its angle brackets.
 */
export function renderMail(
	mail: CheckedMail,
	{ id, date = new Date() }: { readonly id: string; readonly date?: Date },
): string {
	const headers = [`From: ${addressHeaderOf(mail.from)}`];
	if (mail.to.length > 0) headers.push(`To: ${addressListOf(mail.to)}`);
	if (mail.cc.length > 0) headers.push(`Cc: ${addressListOf(mail.cc)}`);
	if (mail.replyTo.length > 0)
		headers.push(`Reply-To: ${addressListOf(mail.replyTo)}`);
	headers.push(
		`Subject: ${encodedWordsOf(mail.subject)}`,
		`Date: ${mailDateOf(date)}`,
		`Message-ID: <${id}>`,
		"MIME-Version: 1.0",
	);
	for (const [name, value] of mail.headers) {
		headers.push(`${name}: ${encodedWordsOf(value)}`);
	}

	let body =
		mail.html === undefined
			? textPartOf("plain", mail.text)
			: multipartOf("alternative", [
					textPartOf("plain", mail.text),
					textPartOf("html", mail.html),
				]);
	if (mail.attachments.length > 0) {
		body = multipartOf("mixed", [
			body,
			...mail.attachments.map((attachment) =>
				partOf(
					[
						`Content-Type: ${attachment.contentType}; ${parameterOf("name", attachment.filename)}`,
						`Content-Disposition: attachment; ${parameterOf("filename", attachment.filename)}`,
						"Content-Transfer-Encoding: base64",
					],
					base64Lines(attachment.content),
				),
			),
		]);
	}
	return `${headers.join(CRLF)}${CRLF}${body}${CRLF}`;
}
