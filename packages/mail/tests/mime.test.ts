import { describe, expect, test } from "bun:test";
import { checkedMailOf, type MailMessage, renderMail } from "@afora/mail";
import { encodedWordsOf, quotedPrintableOf } from "../src/mime";
import { dotStuffed } from "../src/smtp/client";

const rendered = (message: Partial<MailMessage>) =>
	renderMail(
		checkedMailOf({
			from: "shop@example.com",
			to: "ana@example.com",
			subject: "Hi",
			text: "Hello",
			...message,
		}),
		{ id: "kit@example.com", date: new Date(Date.UTC(2026, 11, 14, 9, 5, 7)) },
	);

/** Decodes the RFC 2047 words of a header back to text. */
const decodeWords = (value: string) =>
	value
		.replace(/\r\n /g, "")
		.replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b64: string) =>
			new TextDecoder().decode(
				Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
			),
		);

describe("the message as MIME", () => {
	test("headers: From, To, Cc, Reply-To, Subject, Date, Message-ID, MIME-Version, never Bcc (#330)", () => {
		const raw = rendered({
			from: { name: 'Shop, Inc. "BR"', address: "shop@example.com" },
			cc: ["bia@example.com", "caio@example.com"],
			bcc: "hidden@example.com",
			replyTo: "help@example.com",
			headers: { "X-Order": "42" },
		});
		const head = raw.split("\r\n\r\n")[0] ?? "";
		expect(head).toContain('From: "Shop, Inc. \\"BR\\"" <shop@example.com>');
		expect(head).toContain("To: ana@example.com");
		expect(head).toContain("Cc: bia@example.com,\r\n caio@example.com");
		expect(head).toContain("Reply-To: help@example.com");
		expect(head).toContain("Date: Mon, 14 Dec 2026 09:05:07 +0000");
		expect(head).toContain("Message-ID: <kit@example.com>");
		expect(head).toContain("MIME-Version: 1.0");
		expect(head).toContain("X-Order: 42");
		expect(raw).not.toMatch(/^bcc:/im);
		expect(raw).not.toContain("hidden@example.com");
	});

	test("a header that is not ASCII is RFC 2047 encoded words under 76 characters that decode back (#330)", () => {
		const subject = "Pedido confirmado: ação, coração e 🎉 ".repeat(4);
		const encoded = encodedWordsOf(subject);
		for (const line of encoded.split("\r\n"))
			expect(line.length).toBeLessThanOrEqual(76);
		expect(decodeWords(encoded)).toBe(subject);
		expect(encodedWordsOf("Plain subject")).toBe("Plain subject");
		const raw = rendered({
			subject,
			from: { name: "Loja São João", address: "shop@example.com" },
		});
		expect(/[\u0080-\uffff]/.test(raw)).toBe(false);
		expect(raw).toContain(
			`From: ${encodedWordsOf("Loja São João")} <shop@example.com>`,
		);
	});

	test("text only is text/plain quoted-printable; with html, multipart/alternative (#330)", () => {
		const plain = rendered({ text: "Olá" });
		expect(plain).toContain("Content-Type: text/plain; charset=utf-8");
		expect(plain).toContain("Content-Transfer-Encoding: quoted-printable");
		expect(plain).toContain("Ol=C3=A1");
		const both = rendered({ text: "Hi", html: "<p>Hi</p>" });
		const boundary = /multipart\/alternative; boundary="([^"]+)"/.exec(
			both,
		)?.[1] as string;
		expect(boundary).toMatch(/^afora-[0-9a-f]{24}$/);
		expect(both.indexOf("text/plain")).toBeLessThan(both.indexOf("text/html"));
		expect(both).toContain(`--${boundary}--`);
	});

	test("attachments go in multipart/mixed, in base64, names quoted or RFC 2231 encoded (#330)", () => {
		const raw = rendered({
			html: "<p>x</p>",
			attachments: [
				{
					filename: 'report "1".pdf',
					content: new Uint8Array(100).fill(7),
					contentType: "application/pdf",
				},
				{ filename: "relatório.txt", content: "ok" },
			],
		});
		expect(raw).toContain("multipart/mixed");
		expect(raw).toContain("multipart/alternative");
		expect(raw).toContain(
			'Content-Disposition: attachment; filename="report \\"1\\".pdf"',
		);
		expect(raw).toContain("filename*=UTF-8''relat%C3%B3rio.txt");
		expect(raw).toContain(
			btoa(String.fromCharCode(...new Uint8Array(57).fill(7))),
		);
		for (const line of raw.split("\r\n"))
			expect(line.length).toBeLessThanOrEqual(998);
	});

	test("a long name that is not ASCII is written in RFC 2231 continuations of short folded lines (#330)", () => {
		const filename = "日".repeat(255);
		const raw = rendered({ attachments: [{ filename, content: "x" }] });
		for (const line of raw.split("\r\n"))
			expect(line.length).toBeLessThanOrEqual(998);
		const head = raw.slice(raw.indexOf("Content-Disposition: attachment"));
		const disposition = head.slice(0, head.indexOf("\r\n\r\n"));
		for (const line of disposition.split("\r\n").slice(1, -1))
			expect(line.length).toBeLessThanOrEqual(78);
		const pieces = [
			...disposition.matchAll(/filename\*(\d+)\*=(?:UTF-8'')?([^;\r]+)/g),
		];
		expect(pieces.map((each) => Number(each[1]))).toEqual(
			pieces.map((_, index) => index),
		);
		expect(decodeURIComponent(pieces.map((each) => each[2]).join(""))).toBe(
			filename,
		);
	});

	test("quoted-printable keeps lines under 77, encodes = and a trailing space, and uses CRLF (#330)", () => {
		const encoded = quotedPrintableOf(`a=b \n${"x".repeat(200)}\r\nend`);
		expect(encoded.startsWith("a=3Db=20\r\n")).toBe(true);
		for (const line of encoded.split("\r\n"))
			expect(line.length).toBeLessThanOrEqual(76);
		expect(encoded.endsWith("\r\nend")).toBe(true);
	});

	test("dot-stuffing doubles a dot at the start of each line, the first included (#330)", () => {
		expect(dotStuffed(".a\r\nb.\r\n..c\r\n.")).toBe("..a\r\nb.\r\n...c\r\n..");
	});
});
