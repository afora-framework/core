import { describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { blueprintOf, type ServiceScope, useCaseOf } from "@afora/core";
import { Mail, MailRejected, MailTransportFailed } from "@afora/mail";
import { type SmtpMailOptions, smtpMail } from "@afora/mail/smtp";
import { mailContract } from "@afora/mail/testing";
import { recorded } from "../../../tests/support/record";

/**
 * The kit against a real SMTP server (Mailpit, with AUTH), run only with
 * MAIL_INTEGRATION=1; skipped without it. The `mail-smtp` job of
 * .github/workflows/ci.yml, a required check, and the `live-smtp` job of
 * adapters-live.yml start two Mailpit and set:
 *
 * - MAIL_INTEGRATION_HOST, MAIL_INTEGRATION_PORT: the server that requires STARTTLS (localhost:1025);
 * - MAIL_INTEGRATION_CA: a PEM file with its certificate;
 * - MAIL_INTEGRATION_API: its HTTP API (http://localhost:8025), to read what it received;
 * - MAIL_INTEGRATION_TLS_PORT, MAIL_INTEGRATION_TLS_CA, MAIL_INTEGRATION_TLS_API: the same of the
 *   server with implicit TLS (1465, http://localhost:8026);
 * - MAIL_INTEGRATION_USER, MAIL_INTEGRATION_PASS: the credentials, read through an environment.
 *
 * Both servers take recipients of example.com only (MP_SMTP_ALLOWED_RECIPIENTS).
 */
const env = process.env;

// GitHub sets GITHUB_JOB, so a misspelled variable cannot make the required
// job pass with every case skipped.
test("the required job really reaches a server (#671)", () => {
	if (["mail-smtp", "live-smtp"].includes(env.GITHUB_JOB ?? "")) {
		expect(env.MAIL_INTEGRATION).toBe("1");
	}
});

if (env.MAIL_INTEGRATION === "1") {
	const api = env.MAIL_INTEGRATION_API ?? "http://localhost:8025";
	const tlsApi = env.MAIL_INTEGRATION_TLS_API ?? "http://localhost:8026";
	const host = env.MAIL_INTEGRATION_HOST ?? "localhost";
	const port = Number(env.MAIL_INTEGRATION_PORT ?? 1025);
	const tlsPort = Number(env.MAIL_INTEGRATION_TLS_PORT ?? 1465);
	const auth = {
		user: { env: "MAIL_INTEGRATION_USER" },
		pass: { env: "MAIL_INTEGRATION_PASS" },
	} as const;
	const caOf = (file: string | undefined) =>
		file ? { tls: { ca: readFileSync(file, "utf8") } } : {};
	const starttls: SmtpMailOptions = {
		host,
		port,
		...caOf(env.MAIL_INTEGRATION_CA),
		auth,
		timeout: 10_000,
	};
	const implicit: SmtpMailOptions = {
		host,
		port: tlsPort,
		secure: true,
		...caOf(env.MAIL_INTEGRATION_TLS_CA),
		auth,
		timeout: 10_000,
	};
	const scope = {
		environment: (environment: { load(): unknown }) => environment.load(),
	} as unknown as ServiceScope;
	const serviceOf = (options: SmtpMailOptions) => smtpMail(options)(scope);
	const message = {
		from: "kit@example.com",
		to: "ana@example.com",
		subject: "Kit",
		text: "x",
	};
	/** An address the servers refuse. */
	const refused = "ana@refused.example.org";

	/** The raw message a Mailpit holds for a Message-ID, waiting a little for it to be stored. */
	const receivedBy = async (
		server: string,
		id: string,
	): Promise<string | undefined> => {
		for (let attempt = 0; attempt < 20; attempt++) {
			const list = (await (
				await fetch(`${server}/api/v1/messages?limit=500`)
			).json()) as { messages?: { ID: string; MessageID: string }[] };
			const found = list.messages?.find((each) => each.MessageID === id);
			if (found !== undefined) {
				const raw = await (
					await fetch(`${server}/api/v1/message/${found.ID}/raw`)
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

	for (const [name, options, server] of [
		["STARTTLS", starttls, api],
		["implicit TLS", implicit, tlsApi],
	] as const) {
		describe(name, () => {
			mailContract(recorded("mail-smtp", { describe, it, expect }), {
				name: `smtp against Mailpit, ${name}`,
				use: "smtpMail",
				create: smtpMail(options),
				received: (_service, { id }) => receivedBy(server, id),
			});
		});

		test(`the certificate of the real server is refused without its ca, ${name} (#330)`, async () => {
			const { tls: _, ...untrusting } = options;
			const mail = await serviceOf(untrusting);
			await expect(mail.send(message)).rejects.toBeInstanceOf(
				MailTransportFailed,
			);
		});
	}

	test("a recipient the server refuses is MailRejected with its code (#671)", async () => {
		const mail = await serviceOf(starttls);
		const error = await mail
			.send({ ...message, to: refused })
			.catch((caught) => caught);
		expect(error).toBeInstanceOf(MailRejected);
		expect(error.details.code).toBeGreaterThanOrEqual(500);
		expect(error.details.code).toBeLessThan(600);
		expect(error.details.recipient).toBe(refused);
	});

	test("bad credentials are MailRejected 535 (#671)", async () => {
		process.env.MAIL_INTEGRATION_WRONG = "not the password";
		const mail = await serviceOf({
			...starttls,
			auth: { user: auth.user, pass: { env: "MAIL_INTEGRATION_WRONG" } },
		});
		const error = await mail.send(message).catch((caught) => caught);
		expect(error).toBeInstanceOf(MailRejected);
		expect(error.details.code).toBe(535);
	});

	test("a connection lost mid-send is MailTransportFailed (#671)", async () => {
		// A TCP proxy that drops both sides once the client has written more than
		// the handshake and the commands come to: it is uploading the message.
		let sent = 0;
		const sockets: Socket[] = [];
		const proxy = createServer((client) => {
			const server = connect({ host, port });
			sockets.push(client, server);
			client.on("error", () => {});
			server.on("error", () => {});
			client.on("data", (chunk) => {
				sent += chunk.length;
				if (sent > 100_000) {
					client.destroy();
					server.destroy();
				} else server.write(chunk);
			});
			server.on("data", (chunk) => client.write(chunk));
		});
		await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
		try {
			const mail = await serviceOf({
				...starttls,
				port: (proxy.address() as { port: number }).port,
			});
			const error = await mail
				.send({
					...message,
					attachments: [
						{ filename: "a.bin", content: new Uint8Array(1_000_000) },
					],
				})
				.catch((caught) => caught);
			expect(error).toBeInstanceOf(MailTransportFailed);
			expect(sent).toBeGreaterThan(100_000);
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve) => proxy.close(() => resolve()));
		}
	});

	test("a failure reaches the use case as the exception of the contract (#671)", async () => {
		class Notify extends useCaseOf({
			name: "Notify",
			blueprint: blueprintOf((ctx) => ({ email: ctx.email })),
			response: blueprintOf((ctx) => ({ id: ctx.string })),
			dependencies: { mail: Mail },
		}) {
			override async execute({ mail = this.dependencies.mail } = {}) {
				return mail.send({ ...message, to: this.input.email });
			}
		}
		const mail = await serviceOf(starttls);
		const error = await new Notify({ email: refused })
			.execute({ mail })
			.catch((caught) => caught);
		expect(error).toBeInstanceOf(MailRejected);
		expect(error.details.recipient).toBe(refused);
	});
} else {
	test.skip("smtp against a real server: set MAIL_INTEGRATION=1 to run the kit (#330)", () => {});
}
