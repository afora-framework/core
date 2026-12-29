import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	spyOn,
	test,
} from "bun:test";
import type { ServiceScope } from "@afora/core";
import {
	InvalidMail,
	InvalidMailOptions,
	type MailMessage,
	MailRejected,
	type MailService,
	MailTransportFailed,
} from "@afora/mail";
import { type SmtpMailOptions, services, smtpMail } from "@afora/mail/smtp";
import { mailContract } from "@afora/mail/testing";
import {
	type SmtpServer,
	type SmtpServerScript,
	smtpServer,
	testCertificate,
} from "./fixtures/smtp-server";

process.env.AFORA_MAIL_TEST_USER = "kit";
process.env.AFORA_MAIL_TEST_PASS = "s3cret pass";
const auth = {
	user: { env: "AFORA_MAIL_TEST_USER" },
	pass: { env: "AFORA_MAIL_TEST_PASS" },
} as const;
const credentials = { user: "kit", pass: "s3cret pass" };

const scope = {
	name: "mail",
	context: undefined,
	principal: undefined,
	native: undefined,
	logger: undefined,
	environment: (environment: { load(): unknown }) => environment.load(),
} as unknown as ServiceScope;

const servers: SmtpServer[] = [];
afterAll(async () => {
	await Promise.all(servers.map((server) => server.close()));
});

async function serverOf(script?: SmtpServerScript): Promise<SmtpServer> {
	const server = await smtpServer(script);
	servers.push(server);
	return server;
}

async function serviceOf(
	server: SmtpServer,
	options: Partial<SmtpMailOptions> = {},
): Promise<MailService> {
	return smtpMail({
		host: "127.0.0.1",
		port: server.port,
		tls: { ca: testCertificate().cert },
		timeout: 5000,
		...options,
	})(scope);
}

const message = {
	from: "shop@example.com",
	to: "ana@example.com",
	subject: "Your order",
	text: "Thanks.",
};

const messageOf = (server: SmtpServer, id: string) =>
	server.received.find((each) => each.data.includes(`Message-ID: <${id}>`))
		?.data;

// Started before the suites are declared, so the kit gets the factory itself.
const starttls = await serverOf({ auth: credentials });
const implicit = await serverOf({
	mode: "implicit",
	auth: { ...credentials, mechanisms: ["LOGIN"] },
});

describe("smtpMail passes the contract kit", () => {
	describe("over STARTTLS with AUTH PLAIN", () => {
		mailContract(
			{ describe, it, expect },
			{
				name: "smtp, STARTTLS",
				use: "smtpMail",
				create: smtpMail({
					host: "127.0.0.1",
					port: starttls.port,
					tls: { ca: testCertificate().cert },
					auth,
					timeout: 5000,
				}),
				received: (_service, { id }) => messageOf(starttls, id),
			},
		);
	});

	describe("over implicit TLS with AUTH LOGIN", () => {
		mailContract(
			{ describe, it, expect },
			{
				name: "smtp, implicit TLS",
				create: (scope) =>
					smtpMail({
						host: "127.0.0.1",
						port: implicit.port,
						secure: true,
						tls: { ca: testCertificate().cert },
						auth,
						timeout: 5000,
					})(scope),
				received: (_service, { id }) => messageOf(implicit, id),
			},
		);
	});
});

describe("what goes over the wire", () => {
	test("EHLO, STARTTLS, AUTH, MAIL FROM, RCPT TO for to, cc and bcc, DATA, QUIT, over TLS (#330)", async () => {
		const server = await serverOf({ auth: credentials });
		const mail = await serviceOf(server, { auth });
		await mail.send({
			...message,
			cc: "bia@example.com",
			bcc: ["hidden@example.com", "ana@example.com"],
		});
		const verbs = server.commands.map((line) => line.split(" ", 1)[0]);
		expect(verbs.slice(0, 4)).toEqual(["EHLO", "STARTTLS", "EHLO", "AUTH"]);
		const [received] = server.received;
		expect(received?.encrypted).toBe(true);
		expect(received?.user).toBe("kit");
		expect(received?.from).toBe("shop@example.com");
		expect(received?.to).toEqual([
			"ana@example.com",
			"bia@example.com",
			"hidden@example.com",
		]);
		expect(received?.data).not.toContain("hidden@example.com");
		expect(received?.data).not.toMatch(/^bcc:/im);
		expect(server.commands.at(-1)).toBe("QUIT");
	});

	test("a line that starts with a dot is dot-stuffed and arrives as written (#330)", async () => {
		const server = await serverOf();
		const mail = await serviceOf(server);
		await mail.send({ ...message, text: ".\n..two\n.three" });
		const [received] = server.received;
		expect(received?.wire).toContain("\r\n..\r\n...two\r\n..three");
		expect(received?.data).toContain("\r\n.\r\n..two\r\n.three");
	});

	test("the id is the Message-ID of the message (#330)", async () => {
		const server = await serverOf();
		const mail = await serviceOf(server);
		const { id } = await mail.send(message);
		expect(id).toEndWith("@example.com");
		expect(server.received[0]?.data).toContain(`Message-ID: <${id}>`);
	});
});

describe("TLS is required and verified", () => {
	test("a server with no STARTTLS is refused, credentials or not, before MAIL FROM (#330)", async () => {
		for (const withAuth of [true, false]) {
			const server = await serverOf({
				mode: "plain",
				...(withAuth ? { auth: credentials } : {}),
			});
			const mail = await serviceOf(server, withAuth ? { auth } : {});
			const error = await mail.send(message).catch((caught) => caught);
			expect(error).toBeInstanceOf(MailTransportFailed);
			expect(error.message).toContain("STARTTLS");
			expect(server.commands.some((line) => line.startsWith("AUTH"))).toBe(
				false,
			);
			expect(server.commands.some((line) => line.startsWith("MAIL"))).toBe(
				false,
			);
			expect(server.received).toEqual([]);
		}
	});

	test("insecure: true sends in the clear, credentials included (#330)", async () => {
		const server = await serverOf({ mode: "plain", auth: credentials });
		const mail = await serviceOf(server, { auth, insecure: true });
		await mail.send(message);
		expect(server.received[0]?.encrypted).toBe(false);
		expect(server.received[0]?.user).toBe("kit");
	});

	test("a certificate it does not trust is refused, over STARTTLS and implicit TLS (#330)", async () => {
		for (const mode of ["starttls", "implicit"] as const) {
			const server = await serverOf({ mode, auth: credentials });
			const mail = smtpMail({
				host: "127.0.0.1",
				port: server.port,
				secure: mode === "implicit",
				auth,
				timeout: 5000,
			})(scope);
			const error = await (await mail).send(message).catch((caught) => caught);
			expect(error).toBeInstanceOf(MailTransportFailed);
			expect(error.message).toMatch(/TLS|certificate/i);
			expect(server.commands.some((line) => line.startsWith("AUTH"))).toBe(
				false,
			);
			expect(server.received).toEqual([]);
		}
	});

	test("insecure: true does not skip the check of the certificate (#330)", async () => {
		const server = await serverOf({ auth: credentials });
		const mail = await smtpMail({
			host: "127.0.0.1",
			port: server.port,
			auth,
			insecure: true,
			timeout: 5000,
		})(scope);
		await expect(mail.send(message)).rejects.toBeInstanceOf(
			MailTransportFailed,
		);
		expect(server.received).toEqual([]);
	});

	test("a certificate for another name is refused (#330)", async () => {
		const server = await serverOf();
		const mail = await serviceOf(server, {
			tls: { ca: testCertificate().cert, servername: "mail.example.com" },
		});
		await expect(mail.send(message)).rejects.toBeInstanceOf(
			MailTransportFailed,
		);
		expect(server.received).toEqual([]);
	});

	test("a reply injected before TLS is refused (#330)", async () => {
		const server = await serverOf({ injectAfterStarttls: true });
		const mail = await serviceOf(server);
		const error = await mail.send(message).catch((caught) => caught);
		expect(error).toBeInstanceOf(MailTransportFailed);
		expect(server.received).toEqual([]);
	});
});

describe("refusals of the server", () => {
	test("a refused recipient throws MailRejected with the code (#330)", async () => {
		const server = await serverOf({ refuse: ["gone@example.com"] });
		const mail = await serviceOf(server);
		const error = await mail
			.send({ ...message, cc: "gone@example.com" })
			.catch((caught) => caught);
		expect(error).toBeInstanceOf(MailRejected);
		expect(error.details.code).toBe(550);
		expect(error.details.recipient).toBe("gone@example.com");
		expect(error.layer).toBe("service");
		expect(server.received).toEqual([]);
	});

	test("bad credentials throw MailRejected 535 (#330)", async () => {
		process.env.AFORA_MAIL_TEST_WRONG = "wrong";
		const server = await serverOf({ auth: credentials });
		const mail = await serviceOf(server, {
			auth: { user: auth.user, pass: { env: "AFORA_MAIL_TEST_WRONG" } },
		});
		const error = await mail.send(message).catch((caught) => caught);
		expect(error).toBeInstanceOf(MailRejected);
		expect(error.details.code).toBe(535);
	});

	test("a server that does not answer throws MailTransportFailed after the timeout (#330)", async () => {
		const server = await serverOf({ silent: true });
		const mail = await serviceOf(server, { timeout: 200 });
		const error = await mail.send(message).catch((caught) => caught);
		expect(error).toBeInstanceOf(MailTransportFailed);
		expect(error.message).toContain("200 ms");
	});

	test("a server that floods replies or sends one too long is cut off with MailTransportFailed (#330)", async () => {
		const net = await import("node:net");
		const floods = [
			// Replies never asked for: the client would read them as the answers to its next commands.
			`220 ready\r\n${"250 ok\r\n".repeat(1000)}`,
			// One reply of many long lines.
			`220-${"x".repeat(60_000)}\r\n`.repeat(200),
		];
		for (const flood of floods) {
			const server = net.createServer((socket) => {
				socket.on("error", () => {});
				socket.write(flood);
			});
			await new Promise<void>((resolve) =>
				server.listen(0, "127.0.0.1", resolve),
			);
			const { port } = server.address() as { port: number };
			const mail = await smtpMail({
				host: "127.0.0.1",
				port,
				insecure: true,
				timeout: 2000,
			})(scope);
			const error = await mail.send(message).catch((caught) => caught);
			await new Promise<void>((resolve) => server.close(() => resolve()));
			expect(error).toBeInstanceOf(MailTransportFailed);
			expect(error.message).toMatch(/not asked for|too long/);
		}
	});

	test("a connection lost after the message was taken is MailTransportFailed, and sending again delivers a second one (#671)", async () => {
		const server = await serverOf({ dropFirstReply: true });
		const mail = await serviceOf(server);
		await expect(mail.send(message)).rejects.toBeInstanceOf(
			MailTransportFailed,
		);
		expect(server.received).toHaveLength(1);
		const { id } = await mail.send(message);
		expect(server.received).toHaveLength(2);
		const [first, second] = server.received.map(
			(each) => /^Message-ID: <([^>]+)>/m.exec(each.data)?.[1],
		);
		expect(second).toBe(id);
		expect(first).not.toBe(second);
	});

	test("an accepted message is not held by a QUIT with no answer (#671)", async () => {
		const server = await serverOf({ silentQuit: true });
		const mail = await serviceOf(server, { timeout: 60_000 });
		await mail.send(message);
		expect(server.received).toHaveLength(1);
	}, 5000);

	test("a port with nothing listening throws MailTransportFailed (#330)", async () => {
		const server = await serverOf();
		const port = server.port;
		await server.close();
		const mail = await smtpMail({ host: "127.0.0.1", port, timeout: 2000 })(
			scope,
		);
		await expect(mail.send(message)).rejects.toBeInstanceOf(
			MailTransportFailed,
		);
	});
});

describe("options refused when the service is made", () => {
	const host = "smtp.example.com";
	const refusalOf = (options: object): { details: { reason: string } } => {
		try {
			smtpMail({ host, ...options } as never);
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidMailOptions);
			return error as never;
		}
		throw new Error(`accepted: ${JSON.stringify(options)}`);
	};

	test("a timeout a timer cannot hold is refused, in the catalog too (#671)", () => {
		refusalOf({ timeout: 2_147_483_648 });
		refusalOf({ timeout: 1e10 });
		expect(() => smtpMail({ host, timeout: 2_147_483_647 })).not.toThrow();
		expect(services[0].options.properties.timeout.maximum).toBe(2_147_483_647);
	});

	test("an unknown option is refused with its name (#671)", () => {
		for (const [options, name] of [
			[{ secured: true }, "secured"],
			[{ timeOut: 1 }, "timeOut"],
			[{ tls: { rejectUnauthorized: false } }, "tls.rejectUnauthorized"],
			[{ auth: { ...auth, method: "PLAIN" } }, "auth.method"],
		] as const) {
			expect(refusalOf(options).details.reason).toContain(`"${name}"`);
		}
	});

	test("tls that is not an object is refused with the error of the package (#671)", () => {
		for (const tls of [null, "ca", []]) {
			expect(refusalOf({ tls }).details.reason).toContain("tls");
		}
	});

	test("an invalid from is refused (#671)", () => {
		for (const from of [
			"not-an-address",
			"a@example.com\r\nBcc: b@example.com",
			{},
			null,
		]) {
			expect(refusalOf({ from }).details.reason).toContain("from");
		}
		expect(() =>
			smtpMail({ host, from: { name: "Shop", address: "a@example.com" } }),
		).not.toThrow();
	});
});

describe("nothing connects for an invalid message", () => {
	type Connect = (...args: unknown[]) => unknown;
	const connections: string[] = [];
	let spy: ReturnType<typeof spyOn> | undefined;
	const original = process.getBuiltinModule.bind(process);

	beforeAll(() => {
		// A spy socket: every connect of node:net and node:tls is recorded.
		spy = spyOn(process, "getBuiltinModule").mockImplementation(((
			id: string,
		) => {
			const module = original(id as never) as Record<string, unknown>;
			if (id !== "node:net" && id !== "node:tls") return module;
			return {
				...module,
				connect: (...args: unknown[]) => {
					connections.push(id);
					return (module.connect as Connect)(...args);
				},
			};
		}) as never);
	});
	afterAll(() => spy?.mockRestore());
	afterEach(() => {
		connections.length = 0;
	});

	test("a line break or NUL in the subject, an address, a header or an attachment name throws InvalidMail with no connection (#330)", async () => {
		const server = await serverOf();
		const mail = await serviceOf(server);
		const injected = "x\r\nBcc: victim@example.com";
		const invalid: MailMessage[] = [
			{ ...message, subject: `Hi${"\n"}Bcc: victim@example.com` },
			{ ...message, subject: "Hi\0" },
			{ ...message, to: `ana@example.com${"\r\n"}Bcc: victim@example.com` },
			{ ...message, from: `shop@example.com${"\r"}` },
			{ ...message, cc: ["bia@example.com", "ana@example.com\n"] },
			{ ...message, bcc: "ana@example.com\0" },
			{ ...message, replyTo: { name: injected, address: "ana@example.com" } },
			{ ...message, headers: { "X-Tag": injected } },
			{ ...message, headers: { [`X-Tag${"\r\n"}Bcc`]: "victim@example.com" } },
			{
				...message,
				attachments: [{ filename: `a.txt${"\n"}X: y`, content: "x" }],
			},
			{ ...message, to: "not-an-address" },
		];
		for (const each of invalid) {
			await expect(mail.send(each)).rejects.toBeInstanceOf(InvalidMail);
		}
		expect(connections).toEqual([]);
		expect(server.connections).toBe(0);
		// The spy sees a valid message connect.
		await mail.send(message);
		expect(connections).toEqual(["node:net", "node:tls"]);
		expect(server.connections).toBe(1);
	});
});

describe("where it runs", () => {
	test("on a runtime without node:net and node:tls, send throws MailTransportFailed that says so, and the module still loads (#330)", async () => {
		const spy = spyOn(process, "getBuiltinModule").mockImplementation(
			(() => undefined) as never,
		);
		try {
			const mail = await smtpMail({ host: "smtp.example.com" })(scope);
			const error = await mail.send(message).catch((caught) => caught);
			expect(error).toBeInstanceOf(MailTransportFailed);
			expect(error.message).toContain("node:net");
			expect(error.message).toContain("Workers");
		} finally {
			spy.mockRestore();
		}
	});

	test("bad options throw InvalidMailOptions when the factory is made (#330)", () => {
		for (const options of [
			{ host: "" },
			{ host: "smtp.example.com\r\nX" },
			{ host: "smtp.example.com", port: 0 },
			{ host: "smtp.example.com", port: 70000 },
			{ host: "smtp.example.com", name: "bad name" },
			{ host: "smtp.example.com", timeout: -1 },
			{
				host: "smtp.example.com",
				auth: { user: { env: "A B" }, pass: { env: "P" } },
			},
			{ host: "smtp.example.com", limits: { maxRecipients: 0 } },
			{ host: "smtp.example.com", limits: { maxAll: 3 } },
		]) {
			expect(() => smtpMail(options as never)).toThrow(InvalidMailOptions);
		}
	});

	test("a missing credential variable fails when the service is made, before any connection (#330)", async () => {
		const factory = smtpMail({
			host: "smtp.example.com",
			auth: { user: { env: "AFORA_MAIL_TEST_UNSET_USER" }, pass: auth.pass },
		});
		await expect(
			Promise.resolve().then(() => factory(scope)),
		).rejects.toThrow();
	});
});
