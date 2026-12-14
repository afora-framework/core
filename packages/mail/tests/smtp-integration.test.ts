import { describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ServiceScope } from "@afora/core";
import { MailTransportFailed } from "@afora/mail";
import { smtpMail } from "@afora/mail/smtp";
import { mailContract } from "@afora/mail/testing";

/**
 * The kit against a real SMTP server (Mailpit, over STARTTLS with AUTH),
 * run only with MAIL_INTEGRATION=1; skipped without it. The `integration`
 * job of .github/workflows/ci.yml starts Mailpit and sets:
 *
 * - MAIL_INTEGRATION_HOST, MAIL_INTEGRATION_PORT: the SMTP server (localhost:1025);
 * - MAIL_INTEGRATION_CA: a PEM file with the certificate to trust;
 * - MAIL_INTEGRATION_USER, MAIL_INTEGRATION_PASS: the credentials, read through an environment;
 * - MAIL_INTEGRATION_API: the HTTP API of Mailpit (http://localhost:8025), to read what it received.
 *
 * Passing here, in CI, is the condition to promote `smtpMail` to stable.
 */
const env = process.env;

if (env.MAIL_INTEGRATION === "1") {
	const api = env.MAIL_INTEGRATION_API ?? "http://localhost:8025";

	/** The raw message Mailpit holds for a Message-ID, waiting a little for it to be stored. */
	const received = async (id: string): Promise<string | undefined> => {
		for (let attempt = 0; attempt < 20; attempt++) {
			const list = (await (
				await fetch(`${api}/api/v1/messages?limit=500`)
			).json()) as { messages?: { ID: string; MessageID: string }[] };
			const found = list.messages?.find((each) => each.MessageID === id);
			if (found !== undefined) {
				const raw = await (
					await fetch(`${api}/api/v1/message/${found.ID}/raw`)
				).text();
				// Mailpit puts the envelope on top of what it stores (Bcc, Return-Path,
				// Received), as a delivering server records it: the kit reads the
				// message as the client wrote it, from its first header, From.
				const start = raw.search(/^From:/m);
				return start < 0 ? raw : raw.slice(start);
			}
			await Bun.sleep(100);
		}
		return undefined;
	};

	mailContract(
		{ describe, it, expect },
		{
			name: "smtp against Mailpit",
			use: "smtpMail",
			create: smtpMail({
				host: env.MAIL_INTEGRATION_HOST ?? "localhost",
				port: Number(env.MAIL_INTEGRATION_PORT ?? 1025),
				...(env.MAIL_INTEGRATION_CA
					? { tls: { ca: readFileSync(env.MAIL_INTEGRATION_CA, "utf8") } }
					: {}),
				auth: {
					user: { env: "MAIL_INTEGRATION_USER" },
					pass: { env: "MAIL_INTEGRATION_PASS" },
				},
				timeout: 10_000,
			}),
			received: (_service, { id }) => received(id),
		},
	);

	test("the certificate of the real server is refused without its ca (#330)", async () => {
		const mail = await smtpMail({
			host: env.MAIL_INTEGRATION_HOST ?? "localhost",
			port: Number(env.MAIL_INTEGRATION_PORT ?? 1025),
			auth: {
				user: { env: "MAIL_INTEGRATION_USER" },
				pass: { env: "MAIL_INTEGRATION_PASS" },
			},
			timeout: 10_000,
		})({
			environment: (environment: { load(): unknown }) => environment.load(),
		} as unknown as ServiceScope);
		await expect(
			mail.send({
				from: "kit@example.com",
				to: "ana@example.com",
				subject: "Never sent",
				text: "x",
			}),
		).rejects.toBeInstanceOf(MailTransportFailed);
	});
} else {
	test.skip("smtp against a real server: set MAIL_INTEGRATION=1 to run the kit (#330)", () => {});
}
