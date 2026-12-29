import { MailRejected, MailTransportFailed } from "../exceptions";
import type { MailDelivery } from "../service";

/** The part of a `node:net` or `node:tls` socket the client uses. */
interface SocketLike {
	write(data: string): boolean;
	on(event: string, listener: (...args: never[]) => void): unknown;
	once(event: string, listener: (...args: never[]) => void): unknown;
	removeAllListeners(event?: string): unknown;
	destroy(): void;
	readonly authorized?: boolean;
	readonly authorizationError?: unknown;
}

interface NetLike {
	connect(options: { host: string; port: number }): SocketLike;
}

interface TlsLike {
	connect(options: {
		host?: string;
		port?: number;
		socket?: SocketLike;
		servername?: string;
		ca?: string | readonly string[];
		rejectUnauthorized: true;
		minVersion: "TLSv1.2";
	}): SocketLike;
}

/** How a client reaches one server, with the options checked. */
export interface SmtpConfig {
	readonly host: string;
	readonly port: number;
	readonly secure: boolean;
	readonly insecure: boolean;
	readonly name: string;
	readonly timeout: number;
	readonly ca?: string | readonly string[];
	readonly servername?: string;
}

/** The user and password of `AUTH`. */
export interface SmtpCredentials {
	readonly user: string;
	readonly pass: string;
}

interface Reply {
	readonly code: number;
	readonly lines: readonly string[];
}

const SERVICE = "smtp";
/** The message is accepted before `QUIT`: its answer is not worth more of the caller's time. */
const QUIT_WAIT = 1000;
/** A reply line longer than this, or a reply of more lines, is not SMTP. */
const MAX_BUFFER = 64 * 1024;
const MAX_LINES = 256;
/** The characters of one reply, every line together. */
const MAX_REPLY = 64 * 1024;
/**
 * Replies not asked for yet: the client sends one command at a time (no
 * PIPELINING), so more than this is a server that floods.
 */
const MAX_UNREAD = 4;
/** Whether `host` is an address, which TLS does not take as a server name: IPv4, or IPv6 (a host name has no colon). */
const isAddress = (host: string) =>
	/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");

const transportFailed = (reason: string, cause?: unknown) =>
	new MailTransportFailed({
		source: SERVICE,
		details: { service: SERVICE, reason },
		...(cause === undefined ? {} : { cause }),
	});

/** `node:net` and `node:tls`, looked up when a message is sent, never at load. */
function builtins(): { net: NetLike; tls: TlsLike } {
	const process = (
		globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }
	).process;
	const net = process?.getBuiltinModule?.("node:net") as NetLike | undefined;
	const tls = process?.getBuiltinModule?.("node:tls") as TlsLike | undefined;
	if (
		typeof net?.connect !== "function" ||
		typeof tls?.connect !== "function"
	) {
		throw transportFailed(
			"smtpMail needs node:net and node:tls, which this runtime does not have (Workers, browsers): send mail over SMTP from Bun or Node >= 22, or use a service over HTTP.",
		);
	}
	return { net, tls };
}

const base64 = (text: string) => {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
};

/** A conversation with one server: commands written, replies read in order. */
class Session {
	#socket: SocketLike | undefined;
	#buffer = "";
	#lines: string[] = [];
	#replyLength = 0;
	#replies: Reply[] = [];
	#waiting:
		| { resolve(reply: Reply): void; reject(error: unknown): void }
		| undefined;
	#failure: unknown;
	readonly #decoder = new TextDecoder();
	readonly #timeout: number;

	constructor(timeout: number) {
		this.#timeout = timeout;
	}

	/** Reads from `socket` from now on; the previous socket is left alone. */
	attach(socket: SocketLike): void {
		this.#socket = socket;
		socket.on("data", (chunk: Uint8Array | string) => {
			this.#take(
				typeof chunk === "string"
					? chunk
					: this.#decoder.decode(chunk, { stream: true }),
			);
		});
		socket.on("error", (error: unknown) => {
			this.#fail(
				transportFailed(
					`The connection failed: ${error instanceof Error ? error.message : String(error)}`,
					error,
				),
			);
		});
		socket.on("close", () => {
			this.#fail(transportFailed("The server closed the connection."));
		});
	}

	/** Stops reading the current socket, before TLS takes it over. */
	detach(): SocketLike {
		const socket = this.#socket as SocketLike;
		socket.removeAllListeners("data");
		socket.removeAllListeners("error");
		socket.removeAllListeners("close");
		this.#socket = undefined;
		return socket;
	}

	/** Whether the server sent anything not read yet. */
	get pending(): boolean {
		return (
			this.#buffer !== "" || this.#lines.length > 0 || this.#replies.length > 0
		);
	}

	#take(text: string): void {
		this.#buffer += text;
		for (;;) {
			const end = this.#buffer.indexOf("\n");
			if (end < 0) break;
			const line = this.#buffer.slice(0, end).replace(/\r$/, "");
			this.#buffer = this.#buffer.slice(end + 1);
			const match =
				/^(\d{3})([ -])(.*)$/.exec(line) ?? /^(\d{3})()$/.exec(line);
			if (match === null) {
				this.#fail(
					transportFailed("The server answered out of the SMTP protocol."),
				);
				return;
			}
			this.#lines.push(line);
			this.#replyLength += line.length;
			if (this.#replyLength > MAX_REPLY) {
				this.#fail(transportFailed("The server sent a reply too long."));
				return;
			}
			if (this.#lines.length > MAX_LINES) {
				this.#fail(
					transportFailed("The server sent a reply of too many lines."),
				);
				return;
			}
			if (match[2] !== "-") {
				const code = Number(match[1]);
				const lines = this.#lines.map((each) => each.slice(4));
				this.#lines = [];
				this.#replyLength = 0;
				this.#deliver({ code, lines });
				if (this.#replies.length > MAX_UNREAD) {
					this.#fail(
						transportFailed("The server sent replies it was not asked for."),
					);
					return;
				}
			}
		}
		if (this.#buffer.length > MAX_BUFFER) {
			this.#fail(transportFailed("The server sent a line too long."));
		}
	}

	#deliver(reply: Reply): void {
		const waiting = this.#waiting;
		if (waiting !== undefined) {
			this.#waiting = undefined;
			waiting.resolve(reply);
		} else this.#replies.push(reply);
	}

	#fail(error: unknown): void {
		if (this.#failure !== undefined) return;
		this.#failure = error;
		const waiting = this.#waiting;
		this.#waiting = undefined;
		waiting?.reject(error);
		this.close();
	}

	/** The next reply, or the failure of the connection, within the timeout. */
	read(timeout = this.#timeout): Promise<Reply> {
		const next = this.#replies.shift();
		if (next !== undefined) return Promise.resolve(next);
		if (this.#failure !== undefined) return Promise.reject(this.#failure);
		return new Promise<Reply>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#fail(
					transportFailed(`The server did not answer in ${timeout} ms.`),
				);
			}, timeout);
			this.#waiting = {
				resolve: (reply) => {
					clearTimeout(timer);
					resolve(reply);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			};
		});
	}

	write(text: string): void {
		if (this.#failure !== undefined) throw this.#failure;
		this.#socket?.write(text);
	}

	/** Writes `line` and reads the reply. */
	async command(line: string, timeout?: number): Promise<Reply> {
		this.write(`${line}\r\n`);
		return this.read(timeout);
	}

	/** Waits for the TLS handshake of `socket`, which must end trusted. */
	secured(socket: SocketLike): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(transportFailed(`TLS was not set up in ${this.#timeout} ms.`));
				socket.destroy();
			}, this.#timeout);
			socket.once("secureConnect", () => {
				clearTimeout(timer);
				if (socket.authorized === false) {
					reject(
						transportFailed(
							"The certificate of the server is not trusted.",
							socket.authorizationError,
						),
					);
					socket.destroy();
					return;
				}
				resolve();
			});
			socket.once("error", (error: unknown) => {
				clearTimeout(timer);
				reject(
					transportFailed(
						`TLS could not be set up: ${error instanceof Error ? error.message : String(error)}`,
						error,
					),
				);
			});
		});
	}

	close(): void {
		const socket = this.#socket;
		if (socket === undefined) return;
		socket.removeAllListeners("data");
		socket.removeAllListeners("close");
		// An error after closing is not this call's.
		socket.removeAllListeners("error");
		socket.on("error", () => {});
		socket.destroy();
		this.#socket = undefined;
	}
}

/** Throws `MailRejected` unless the reply has one of `codes`. */
function expected(
	reply: Reply,
	codes: readonly number[],
	recipient?: string,
): void {
	if (codes.includes(reply.code)) return;
	throw new MailRejected({
		source: SERVICE,
		details: {
			service: SERVICE,
			code: reply.code,
			reply: reply.lines.join(" ").slice(0, 512),
			...(recipient === undefined ? {} : { recipient }),
		},
	});
}

/** The extensions an EHLO reply lists, in upper case: `STARTTLS`, `AUTH PLAIN LOGIN`. */
const extensionsOf = (reply: Reply) =>
	reply.lines.slice(1).map((line) => line.trim().toUpperCase());

/** `text` with every line that starts with a dot given another (RFC 5321 4.5.2). */
export function dotStuffed(text: string): string {
	return text.replace(/(^|\r\n)\./g, "$1..");
}

/**
 * Sends one message over a new connection: EHLO, STARTTLS (required
 * unless `secure`, or `insecure`), AUTH PLAIN or LOGIN when there are
 * credentials, MAIL FROM, RCPT TO for each recipient (`bcc` included),
 * DATA with dot-stuffing, QUIT. The certificate is verified; there is no
 * option to skip that.
 */
export async function sendOverSmtp(
	config: SmtpConfig,
	credentials: SmtpCredentials | undefined,
	delivery: MailDelivery,
): Promise<void> {
	const { net, tls } = builtins();
	const servername =
		config.servername ?? (isAddress(config.host) ? undefined : config.host);
	const tlsOptions = {
		...(servername === undefined ? {} : { servername }),
		...(config.ca === undefined ? {} : { ca: config.ca }),
		rejectUnauthorized: true as const,
		minVersion: "TLSv1.2" as const,
	};
	const session = new Session(config.timeout);
	try {
		let encrypted = config.secure;
		if (config.secure) {
			const socket = tls.connect({
				host: config.host,
				port: config.port,
				...tlsOptions,
			});
			const ready = session.secured(socket);
			session.attach(socket);
			await ready;
		} else {
			session.attach(net.connect({ host: config.host, port: config.port }));
		}
		expected(await session.read(), [220]);
		let hello = await session.command(`EHLO ${config.name}`);
		expected(hello, [250]);
		if (!encrypted) {
			if (extensionsOf(hello).includes("STARTTLS")) {
				expected(await session.command("STARTTLS"), [220]);
				// Anything the server sent before TLS could be an injected reply.
				if (session.pending) {
					throw transportFailed(
						"The server sent data after STARTTLS, before TLS.",
					);
				}
				const plain = session.detach();
				const socket = tls.connect({
					socket: plain,
					host: config.host,
					...tlsOptions,
				});
				const ready = session.secured(socket);
				session.attach(socket);
				await ready;
				encrypted = true;
				hello = await session.command(`EHLO ${config.name}`);
				expected(hello, [250]);
			} else if (!config.insecure) {
				throw transportFailed(
					"The server offers no STARTTLS: smtpMail sends over TLS only. Use secure: true for implicit TLS, or insecure: true to send in the clear.",
				);
			}
		}
		if (credentials !== undefined) {
			if (!encrypted && !config.insecure) {
				throw transportFailed("Credentials are sent over TLS only.");
			}
			const auth = extensionsOf(hello).find((line) => /^AUTH[ =]/.test(line));
			const mechanisms = auth?.slice(5).split(/\s+/) ?? [];
			if (mechanisms.includes("PLAIN")) {
				expected(
					await session.command(
						`AUTH PLAIN ${base64(`\0${credentials.user}\0${credentials.pass}`)}`,
					),
					[235],
				);
			} else if (mechanisms.includes("LOGIN")) {
				expected(await session.command("AUTH LOGIN"), [334]);
				expected(await session.command(base64(credentials.user)), [334]);
				expected(await session.command(base64(credentials.pass)), [235]);
			} else {
				throw transportFailed(
					"The server offers neither AUTH PLAIN nor AUTH LOGIN.",
				);
			}
		}
		expected(
			await session.command(`MAIL FROM:<${delivery.envelope.from}>`),
			[250],
		);
		for (const recipient of delivery.envelope.to) {
			expected(
				await session.command(`RCPT TO:<${recipient}>`),
				[250, 251],
				recipient,
			);
		}
		expected(await session.command("DATA"), [354]);
		session.write(dotStuffed(delivery.raw()));
		expected(await session.command("."), [250]);
		try {
			await session.command("QUIT", Math.min(config.timeout, QUIT_WAIT));
		} catch {
			// The message is accepted; how the server says goodbye does not change that.
		}
	} finally {
		session.close();
	}
}
