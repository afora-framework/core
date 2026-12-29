import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

/** A self-signed certificate for `localhost` and 127.0.0.1, made by `openssl` once per run. */
export interface TestCertificate {
	readonly key: string;
	readonly cert: string;
}

let made: TestCertificate | undefined;

export function testCertificate(): TestCertificate {
	if (made !== undefined) return made;
	const dir = mkdtempSync(join(tmpdir(), "afora-mail-tls-"));
	try {
		const result = Bun.spawnSync([
			"openssl",
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			join(dir, "key.pem"),
			"-out",
			join(dir, "cert.pem"),
			"-days",
			"2",
			"-subj",
			"/CN=localhost",
			"-addext",
			"subjectAltName=DNS:localhost,IP:127.0.0.1",
		]);
		if (result.exitCode !== 0) {
			throw new Error(`openssl failed: ${result.stderr.toString()}`);
		}
		made = {
			key: readFileSync(join(dir, "key.pem"), "utf8"),
			cert: readFileSync(join(dir, "cert.pem"), "utf8"),
		};
		return made;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** A message the server accepted. */
export interface ReceivedMail {
	readonly from: string;
	readonly to: readonly string[];
	/** The DATA, dot-stuffing undone, without the final dot. */
	readonly data: string;
	/** What came over the wire for DATA, before the dot-stuffing was undone. */
	readonly wire: string;
	/** Whether it came over TLS. */
	readonly encrypted: boolean;
	/** The user that authenticated, if any. */
	readonly user?: string;
}

/** How the scripted server behaves. */
export interface SmtpServerScript {
	/** `starttls` (the default): offers STARTTLS; `implicit`: TLS from the first byte; `plain`: no TLS at all. */
	readonly mode?: "starttls" | "implicit" | "plain";
	/** The user and password it takes, and the mechanisms it offers (`PLAIN` and `LOGIN` by default). */
	readonly auth?: {
		readonly user: string;
		readonly pass: string;
		readonly mechanisms?: readonly ("PLAIN" | "LOGIN")[];
	};
	/** Recipients it refuses with 550. */
	readonly refuse?: readonly string[];
	/** Writes a forged reply together with the 220 of STARTTLS, as an attacker in the middle would. */
	readonly injectAfterStarttls?: boolean;
	/** Takes the first message and closes the connection in place of its `250`. */
	readonly dropFirstReply?: boolean;
	/** Never answers `QUIT`. */
	readonly silentQuit?: boolean;
	/** Never answers the greeting. */
	readonly silent?: boolean;
}

/** A local SMTP server that follows a script and records what it receives. */
export interface SmtpServer {
	readonly port: number;
	readonly received: ReceivedMail[];
	/** Every command line, in order, as the server read it (AUTH data included). */
	readonly commands: string[];
	connections: number;
	close(): Promise<void>;
}

/** Starts a scripted SMTP server on 127.0.0.1, on a free port. */
export async function smtpServer(
	script: SmtpServerScript = {},
): Promise<SmtpServer> {
	const mode = script.mode ?? "starttls";
	const { key, cert } = testCertificate();
	const received: ReceivedMail[] = [];
	const commands: string[] = [];
	const sockets = new Set<net.Socket>();

	const serve = (first: net.Socket, startsEncrypted: boolean) => {
		let socket: net.Socket = first;
		let encrypted = startsEncrypted;
		let buffer = "";
		let state: "command" | "data" | "login-user" | "login-pass" = "command";
		let from = "";
		let to: string[] = [];
		let data: string[] = [];
		let user: string | undefined;
		let loginUser = "";
		const write = (text: string) => socket.write(`${text}\r\n`);
		const decode = (text: string) => atob(text);

		const ehlo = () => {
			const lines = ["250-localhost greets you"];
			if (mode === "starttls" && !encrypted) lines.push("250-STARTTLS");
			if (script.auth !== undefined) {
				lines.push(
					`250-AUTH ${(script.auth.mechanisms ?? ["PLAIN", "LOGIN"]).join(" ")}`,
				);
			}
			lines.push("250 8BITMIME");
			socket.write(`${lines.join("\r\n")}\r\n`);
		};

		const onLine = (line: string) => {
			commands.push(line);
			if (state === "data") {
				if (line === ".") {
					state = "command";
					const wire = data.join("\r\n");
					received.push({
						from,
						to,
						data: data
							.map((each) => (each.startsWith(".") ? each.slice(1) : each))
							.join("\r\n"),
						wire,
						encrypted,
						...(user === undefined ? {} : { user }),
					});
					data = [];
					if (script.dropFirstReply && received.length === 1) socket.destroy();
					else write("250 2.0.0 queued");
				} else data.push(line);
				return;
			}
			if (state === "login-user") {
				loginUser = decode(line);
				state = "login-pass";
				write(`334 ${btoa("Password:")}`);
				return;
			}
			if (state === "login-pass") {
				state = "command";
				if (
					loginUser === script.auth?.user &&
					decode(line) === script.auth?.pass
				) {
					user = loginUser;
					write("235 2.7.0 accepted");
				} else write("535 5.7.8 bad credentials");
				return;
			}
			const verb = line.split(" ", 1)[0]?.toUpperCase();
			if (verb === "EHLO") ehlo();
			else if (verb === "STARTTLS" && mode === "starttls" && !encrypted) {
				socket.write(
					script.injectAfterStarttls
						? "220 go ahead\r\n250 forged\r\n"
						: "220 go ahead\r\n",
				);
				socket.removeAllListeners("data");
				const secure = new tls.TLSSocket(socket, { isServer: true, key, cert });
				secure.on("error", () => {});
				secure.on("data", onData);
				socket = secure as unknown as net.Socket;
				encrypted = true;
				buffer = "";
			} else if (verb === "AUTH") {
				const [, mechanism, initial] = line.split(" ");
				if (mechanism?.toUpperCase() === "PLAIN" && initial !== undefined) {
					const [, name, pass] = decode(initial).split("\0");
					if (name === script.auth?.user && pass === script.auth?.pass) {
						user = name;
						write("235 2.7.0 accepted");
					} else write("535 5.7.8 bad credentials");
				} else if (mechanism?.toUpperCase() === "LOGIN") {
					state = "login-user";
					write(`334 ${btoa("Username:")}`);
				} else write("504 5.5.4 unknown mechanism");
			} else if (verb === "MAIL") {
				if (script.auth !== undefined && user === undefined) {
					write("530 5.7.0 authentication required");
					return;
				}
				from = /<([^>]*)>/.exec(line)?.[1] ?? "";
				to = [];
				write("250 2.1.0 ok");
			} else if (verb === "RCPT") {
				const rcpt = /<([^>]*)>/.exec(line)?.[1] ?? "";
				if (script.refuse?.includes(rcpt)) {
					write("550 5.1.1 no such user");
					return;
				}
				to.push(rcpt);
				write("250 2.1.5 ok");
			} else if (verb === "DATA") {
				state = "data";
				write("354 end with <CRLF>.<CRLF>");
			} else if (verb === "QUIT" && script.silentQuit) {
				return;
			} else if (verb === "QUIT") {
				write("221 2.0.0 bye");
				socket.end();
			} else if (verb === "RSET" || verb === "NOOP") write("250 ok");
			else write("502 5.5.2 not implemented");
		};

		function onData(chunk: Buffer) {
			buffer += chunk.toString("latin1");
			for (;;) {
				const end = buffer.indexOf("\r\n");
				if (end < 0) break;
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				onLine(line);
			}
		}

		socket.on("data", onData);
		socket.on("error", () => {});
		if (!script.silent) write("220 localhost ESMTP scripted");
	};

	const server =
		mode === "implicit"
			? tls.createServer({ key, cert }, (socket) => {
					sockets.add(socket);
					serve(socket, true);
				})
			: net.createServer((socket) => {
					sockets.add(socket);
					serve(socket, false);
				});
	const state: SmtpServer = {
		port: 0,
		received,
		commands,
		connections: 0,
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy();
				server.close(() => resolve());
			}),
	};
	server.on("connection", () => {
		state.connections++;
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	(state as { port: number }).port = (server.address() as net.AddressInfo).port;
	return state;
}
