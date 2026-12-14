import { describe, expect, test } from "bun:test";
import { ExceptionLayers } from "@afora/core";
import {
	checkedMailOf,
	checkMail,
	DEFAULT_MAIL_LIMITS,
	InvalidMail,
	type MailIssueCode,
	type MailMessage,
} from "@afora/mail";

const message: MailMessage = {
	from: "shop@example.com",
	to: "ana@example.com",
	subject: "Your order",
	text: "Thanks.",
};

const codesOf = (
	input: MailMessage,
	options?: Parameters<typeof checkMail>[1],
) => (checkMail(input, options).issues ?? []).map((issue) => issue.code);

const BREAKS = ["\r\n", "\r", "\n", "\0"];

describe("checkMail is a pure check of a message", () => {
	test("a valid message gives the checked message: lists, lowercased addresses, bytes (#330)", () => {
		const checked = checkMail({
			...message,
			from: { name: "Shop", address: " Shop@Example.com " },
			cc: ["Bia@Example.com"],
			attachments: [
				{ filename: "a.txt", content: "olá" },
				{
					filename: "b.bin",
					content: "AAEC",
					encoding: "base64",
					contentType: "Application/Octet-Stream",
				},
			],
			headers: { "X-Order": "42" },
		});
		expect(checked.issues).toBeUndefined();
		expect(checked.value?.from).toEqual({
			name: "Shop",
			address: "shop@example.com",
		});
		expect(checked.value?.to).toEqual([{ address: "ana@example.com" }]);
		expect(checked.value?.cc).toEqual([{ address: "bia@example.com" }]);
		expect(checked.value?.bcc).toEqual([]);
		expect(checked.value?.attachments[0]?.content).toEqual(
			new TextEncoder().encode("olá"),
		);
		expect(checked.value?.attachments[1]?.content).toEqual(
			Uint8Array.from([0, 1, 2]),
		);
		expect(checked.value?.attachments[1]?.contentType).toBe(
			"application/octet-stream",
		);
		expect(checked.value?.headers).toEqual([["X-Order", "42"]]);
	});

	test("it does not change the message it reads (#330)", () => {
		const input = { ...message, to: ["Ana@Example.com"] };
		const copy = structuredClone(input);
		checkMail(input);
		expect(input).toEqual(copy);
	});

	test("CR, LF or NUL in the subject, an address, a display name, a header or an attachment name is a line_break issue (#330)", () => {
		for (const brk of BREAKS) {
			const cases: [MailMessage, (string | number)[]][] = [
				[{ ...message, subject: `a${brk}Bcc: x@example.com` }, ["subject"]],
				[{ ...message, from: `shop@example.com${brk}` }, ["from"]],
				[{ ...message, to: `ana@example.com${brk}` }, ["to"]],
				[
					{ ...message, cc: ["bia@example.com", `${brk}ana@example.com`] },
					["cc", 1],
				],
				[
					{ ...message, bcc: `ana@example.com${brk}Bcc: x@example.com` },
					["bcc"],
				],
				[
					{
						...message,
						replyTo: { name: `A${brk}B`, address: "ana@example.com" },
					},
					["replyTo", "name"],
				],
				[
					{ ...message, headers: { "X-A": `v${brk}Bcc: x@example.com` } },
					["headers", "X-A"],
				],
				[
					{ ...message, headers: { [`X-A${brk}Bcc`]: "v" } },
					["headers", `X-A${brk}Bcc`],
				],
				[
					{
						...message,
						attachments: [{ filename: `a${brk}.txt`, content: "x" }],
					},
					["attachments", 0, "filename"],
				],
			];
			for (const [input, path] of cases) {
				const issues = checkMail(input).issues ?? [];
				expect(issues.map((issue) => issue.code)).toEqual(["line_break"]);
				expect(issues[0]?.path).toEqual(path);
			}
		}
	});

	test("an address the Std email property rejects is invalid_address, even one it would trim into shape (#330)", () => {
		for (const address of [
			"ana",
			"ana@",
			"@example.com",
			"ana @example.com",
			"ação@example.com",
			`${"a".repeat(250)}@example.com`,
		]) {
			expect(codesOf({ ...message, to: address })).toEqual([
				address.length > 254 ? "too_long" : "invalid_address",
			]);
		}
		// Trimming would make "ana@example.com\n" valid: the line break is refused first.
		expect(codesOf({ ...message, to: "ana@example.com\n" })).toEqual([
			"line_break",
		]);
	});

	test("an address with a quoted local part is invalid_address: it would reach MAIL FROM and RCPT TO as is (#330)", () => {
		for (const address of [
			'"ana> NOTIFY=NEVER"@example.com',
			'"ana b"@example.com',
			'"ana\u0001"@example.com',
			'"ana\x7f"@example.com',
			'"ação"@example.com',
			'"ana\u2028"@example.com',
			'"ana,bob"@example.com',
		]) {
			expect(codesOf({ ...message, to: address })).toEqual(["invalid_address"]);
			expect(codesOf({ ...message, from: address })).toEqual([
				"invalid_address",
			]);
			expect(codesOf({ ...message, to: { name: "Ana", address } })).toEqual([
				"invalid_address",
			]);
		}
		// A domain in IDNA form is still an address.
		expect(codesOf({ ...message, to: "ana@xn--bcher-kva.example" })).toEqual(
			[],
		);
	});

	test("reserved headers are refused in any case, Content-* by prefix (#330)", () => {
		for (const name of [
			"From",
			"to",
			"CC",
			"Bcc",
			"Reply-To",
			"subject",
			"Date",
			"Message-ID",
			"MIME-Version",
			"Sender",
			"Return-Path",
			"Content-Type",
			"content-transfer-encoding",
			"Content-Disposition",
		]) {
			expect(codesOf({ ...message, headers: { [name]: "x" } })).toEqual([
				"reserved_header",
			]);
		}
		expect(
			codesOf({ ...message, headers: { "X-Mailer": "a", "x-mailer": "b" } }),
		).toEqual(["duplicate_header"]);
		for (const name of ["X Tag", "X:Tag", "Ação", ""]) {
			expect(codesOf({ ...message, headers: { [name]: "x" } })).toEqual([
				"invalid_header_name",
			]);
		}
	});

	test("recipients and attachments have limits the options lower or raise (#330)", () => {
		const many = (count: number) =>
			Array.from({ length: count }, (_, i) => `r${i}@example.com`);
		expect(codesOf({ ...message, to: many(50) })).toEqual([]);
		expect(
			codesOf({ ...message, to: many(30), cc: many(10), bcc: many(11) }),
		).toEqual(["too_many_recipients"]);
		expect(
			codesOf({ ...message, to: many(3) }, { limits: { maxRecipients: 2 } }),
		).toEqual(["too_many_recipients"]);
		expect(
			codesOf({ ...message, to: many(80) }, { limits: { maxRecipients: 100 } }),
		).toEqual([]);

		const files = (count: number, bytes = 1) =>
			Array.from({ length: count }, (_, i) => ({
				filename: `${i}.bin`,
				content: new Uint8Array(bytes),
			}));
		expect(codesOf({ ...message, attachments: files(11) })).toEqual([
			"too_many_attachments",
		]);
		expect(
			codesOf({ ...message, attachments: files(2, 6 * 1024 * 1024) }),
		).toEqual(["attachments_too_large"]);
		expect(
			codesOf(
				{ ...message, attachments: files(2, 600) },
				{ limits: { maxAttachmentBytes: 1000 } },
			),
		).toEqual(["attachments_too_large"]);
		expect(
			codesOf(
				{ ...message, attachments: files(20) },
				{ limits: { maxAttachments: 20 } },
			),
		).toEqual([]);
	});

	test("text and html together have a limit in bytes, 10 MiB unless the options change it (#330)", () => {
		const mib = 1024 * 1024;
		expect(DEFAULT_MAIL_LIMITS.maxBodyBytes).toBe(10 * mib);
		const half = "a".repeat(5 * mib);
		expect(codesOf({ ...message, text: half, html: half })).toEqual([]);
		expect(codesOf({ ...message, text: half, html: `${half}a` })).toEqual([
			"body_too_large",
		]);
		// Counted in UTF-8: "é" is two bytes, an emoji four.
		expect(
			codesOf(
				{ ...message, text: "é".repeat(6) },
				{ limits: { maxBodyBytes: 11 } },
			),
		).toEqual(["body_too_large"]);
		expect(
			codesOf({ ...message, text: "😀😀" }, { limits: { maxBodyBytes: 8 } }),
		).toEqual([]);
		expect(
			codesOf({ ...message, text: "😀😀" }, { limits: { maxBodyBytes: 7 } }),
		).toEqual(["body_too_large"]);
	});

	test("the sender comes from the message, else the options; neither is missing_sender (#330)", () => {
		const { from: _, ...noSender } = message;
		expect(codesOf(noSender)).toEqual(["missing_sender"]);
		expect(
			checkMail(noSender, { from: "Default@Example.com" }).value?.from,
		).toEqual({ address: "default@example.com" });
		expect(
			checkMail(message, { from: "default@example.com" }).value?.from.address,
		).toBe("shop@example.com");
	});

	test("other shapes are refused with their codes, every issue at once (#330)", () => {
		const cases: [unknown, MailIssueCode[]][] = [
			[null, ["invalid_type"]],
			[{ ...message, to: [] }, ["missing_recipient"]],
			[{ ...message, to: undefined }, ["missing_recipient"]],
			[{ ...message, subject: 1 }, ["invalid_type"]],
			[{ ...message, subject: "x".repeat(901) }, ["too_long"]],
			[{ ...message, text: undefined }, ["invalid_type"]],
			[
				{
					...message,
					attachments: [{ filename: "a", content: "%%%", encoding: "base64" }],
				},
				["invalid_base64"],
			],
			[
				{
					...message,
					attachments: [
						{
							filename: "a",
							content: "x",
							contentType: "text/html; charset=x",
						},
					],
				},
				["invalid_content_type"],
			],
			[
				{ ...message, subject: "a\n", to: "nope", headers: { From: "x" } },
				["invalid_address", "line_break", "reserved_header"],
			],
		];
		for (const [input, codes] of cases) {
			expect(codesOf(input as MailMessage).sort()).toEqual([...codes].sort());
		}
	});

	test("checkedMailOf throws InvalidMail of the layer service with the issues (#330)", () => {
		let error: unknown;
		try {
			checkedMailOf({ ...message, subject: "a\r\nb" });
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(InvalidMail);
		const invalid = error as InstanceType<typeof InvalidMail>;
		expect(invalid.layer).toBe(ExceptionLayers.Service);
		expect(invalid.details.issues.map((issue) => issue.code)).toEqual([
			"line_break",
		]);
	});
});
