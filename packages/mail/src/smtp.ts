/**
 * `@afora/mail/smtp`: a mail service over SMTP. `mailContract` runs against a
 * real server (Mailpit, with STARTTLS and with implicit TLS) in the required
 * `mail-smtp` job of `.github/workflows/ci.yml`. It has not run against a
 * hosted provider. See the limits in `docs/mail.md`.
 *
 * `node:net` and `node:tls` are looked up when a message is sent, so the
 * module loads anywhere; sending throws `MailTransportFailed` on a runtime
 * without them (Workers, browsers).
 */
import { blueprintOf, environmentOf, type ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { checkMail } from "./checks";
import { InvalidMailOptions } from "./exceptions";
import { checkLimits, mailServiceOf } from "./service";
import {
	type SmtpConfig,
	type SmtpCredentials,
	sendOverSmtp,
} from "./smtp/client";
import type { MailAddress, MailLimits, MailService } from "./types";

/** A process variable, by name: where a secret is, never the secret. */
export interface SmtpVariable {
	readonly env: string;
}

/** What {@link smtpMail} takes: JSON, so an `afora.json` can give it. */
export interface SmtpMailOptions {
	readonly host: string;
	/** 465 with `secure`, else 587. */
	readonly port?: number;
	/**
	 * `true`: TLS from the first byte (port 465). `false` (the default):
	 * the connection starts in the clear and is upgraded with STARTTLS,
	 * which the server must offer.
	 */
	readonly secure?: boolean;
	/** The process variables of the user and the password of `AUTH`, read through an environment. */
	readonly auth?: { readonly user: SmtpVariable; readonly pass: SmtpVariable };
	/** The sender of a message that gives none. */
	readonly from?: MailAddress;
	/**
	 * Sends in the clear when the server offers no STARTTLS, credentials
	 * included. Only for a server on the same machine or a test; never on a
	 * network you do not control.
	 */
	readonly insecure?: boolean;
	/**
	 * TLS: `ca`, the PEM certificates to trust besides the system's (a
	 * private CA, a test certificate); `servername`, the name the
	 * certificate is checked against (`host` by default). The certificate
	 * is always verified.
	 */
	readonly tls?: {
		readonly ca?: string | readonly string[];
		readonly servername?: string;
	};
	/** The name the client gives in `EHLO`; `localhost` by default. */
	readonly name?: string;
	/**
	 * Milliseconds to wait for each reply; 30000 by default. There is no
	 * deadline for the whole send. The wait for the reply that accepts the
	 * message covers its upload too: raise it for large attachments. At most
	 * 2147483647.
	 */
	readonly timeout?: number;
	/** The limits of the checks before sending. */
	readonly limits?: Partial<MailLimits>;
}

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST = /^[A-Za-z0-9._:[\]-]{1,253}$/;
const EHLO_NAME =
	/^([A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})*|\[[0-9A-Fa-f.:]+\])$/;

const invalid = (reason: string): never => {
	throw new InvalidMailOptions({ source: "smtpMail", details: { reason } });
};

/** The largest delay a timer holds; a larger one fires at once. */
const MAX_TIMEOUT = 2_147_483_647;
const OPTION_KEYS = [
	"host",
	"port",
	"secure",
	"auth",
	"from",
	"insecure",
	"tls",
	"name",
	"timeout",
	"limits",
];

/** Refuses a key of `value` that is none of `keys`, by its name. */
function onlyKnown(value: unknown, keys: readonly string[], prefix = ""): void {
	if (typeof value !== "object" || value === null) return;
	const unknown = Object.keys(value).find((key) => !keys.includes(key));
	if (unknown !== undefined)
		invalid(`smtpMail takes no "${prefix}${unknown}".`);
}

/** Refuses a default sender no message could be sent from. */
function checkFrom(from: MailAddress): void {
	const { issues = [] } = checkMail(
		{ to: "to@example.com", subject: "", text: "" },
		{ from },
	);
	if (issues.some((issue) => issue.path[0] === "from")) {
		invalid("from must be an email address, or { name, address }.");
	}
}

/** The options checked and with their defaults; throws `InvalidMailOptions`. */
function configOf(options: SmtpMailOptions): SmtpConfig {
	if (typeof options !== "object" || options === null) {
		invalid("smtpMail takes an object of options.");
	}
	onlyKnown(options, OPTION_KEYS);
	const { host, port, secure = false, insecure = false, tls = {} } = options;
	if (typeof tls !== "object" || tls === null || Array.isArray(tls)) {
		invalid("tls must be an object.");
	}
	onlyKnown(tls, ["ca", "servername"], "tls.");
	onlyKnown(options.auth, ["user", "pass"], "auth.");
	if (options.from !== undefined) checkFrom(options.from);
	const name = options.name ?? "localhost";
	const timeout = options.timeout ?? 30_000;
	if (typeof host !== "string" || !HOST.test(host)) {
		invalid("host must be a host name or an address.");
	}
	if (
		port !== undefined &&
		(!Number.isInteger(port) || port < 1 || port > 65_535)
	) {
		invalid("port must be an integer from 1 to 65535.");
	}
	if (typeof secure !== "boolean") invalid("secure must be true or false.");
	if (typeof insecure !== "boolean") invalid("insecure must be true or false.");
	if (typeof name !== "string" || !EHLO_NAME.test(name)) {
		invalid("name must be a domain name or an address in brackets.");
	}
	if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) {
		invalid(`timeout must be an integer of 1 to ${MAX_TIMEOUT} milliseconds.`);
	}
	const ca = tls.ca;
	if (
		ca !== undefined &&
		typeof ca !== "string" &&
		!(Array.isArray(ca) && ca.every((each) => typeof each === "string"))
	) {
		invalid("tls.ca must be a PEM string or a list of them.");
	}
	if (tls.servername !== undefined && typeof tls.servername !== "string") {
		invalid("tls.servername must be a string.");
	}
	if (options.auth !== undefined) {
		for (const key of ["user", "pass"] as const) {
			const env = options.auth?.[key]?.env;
			if (typeof env !== "string" || !VARIABLE.test(env)) {
				invalid(`auth.${key}.env must name a process variable.`);
			}
		}
	}
	checkLimits(options.limits, "smtpMail");
	return {
		host,
		port: port ?? (secure ? 465 : 587),
		secure,
		insecure,
		name,
		timeout,
		...(ca === undefined ? {} : { ca }),
		...(tls.servername === undefined ? {} : { servername: tls.servername }),
	};
}

/**
 * A mail service over SMTP, as the factory of the service `"mail"`: an
 * application gives it in `services.mail`, and an `afora.json` names it as
 * `{ "use": "smtpMail", "options": { "host": "smtp.example.com" } }`.
 * Each message goes over a new connection; TLS is required, implicit
 * (`secure: true`) or by STARTTLS, unless `insecure: true`; the certificate
 * is verified. The user and password come from an environment of the
 * process variables `auth` names, never from the options. Options are
 * checked here (`InvalidMailOptions`); a message is checked before any
 * connection opens (`InvalidMail`).
 *
 * The adapter does not retry. When the connection is lost or times out after
 * the message was written, it is not known whether the server accepted it:
 * sending again may deliver it twice.
 *
 * @example
 * ```ts
 * import { smtpMail } from "@afora/mail/smtp";
 *
 * const mail = smtpMail({
 * 	host: "smtp.example.com",
 * 	from: { name: "Shop", address: "no-reply@shop.example" },
 * 	auth: { user: { env: "SMTP_USER" }, pass: { env: "SMTP_PASS" } },
 * });
 * ```
 */
export function smtpMail(
	options: SmtpMailOptions,
): ServiceFactory<MailService> {
	const config = configOf(options);
	const auth = options.auth;
	const Credentials =
		auth === undefined
			? undefined
			: environmentOf(
					blueprintOf((ctx) => ({
						[auth.user.env]: ctx.string,
						[auth.pass.env]: ctx.string,
					})),
				);
	return serviceFactoryOf({
		name: "smtpMail",
		options: options as never,
		create: (scope, { from, limits }: SmtpMailOptions) => {
			let credentials: SmtpCredentials | undefined;
			if (Credentials !== undefined && auth !== undefined) {
				const variables = scope.environment(Credentials) as Readonly<
					Record<string, string>
				>;
				credentials = {
					user: variables[auth.user.env] as string,
					pass: variables[auth.pass.env] as string,
				};
			}
			return mailServiceOf({
				name: "smtp",
				...(from === undefined ? {} : { from }),
				...(limits === undefined ? {} : { limits }),
				deliver: async (delivery) => {
					await sendOverSmtp(config, credentials, delivery);
				},
			});
		},
	});
}

const variable = {
	type: "object",
	additionalProperties: false,
	required: ["env"],
	properties: { env: { type: "string" } },
} as const;

const address = {
	anyOf: [
		{ type: "string" },
		{
			type: "object",
			additionalProperties: false,
			required: ["address"],
			properties: { name: { type: "string" }, address: { type: "string" } },
		},
	],
} as const;

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/mail/smtp`).
 */
export const services = [
	{
		name: "smtpMail",
		module: "@afora/mail/smtp",
		export: "smtpMail",
		methods: { send: 1 },
		description:
			"A mail service over SMTP with TLS required, implicit or by STARTTLS. The user and password are read from the process variables auth names.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["host"],
			properties: {
				host: { type: "string" },
				port: { type: "integer", minimum: 1, maximum: 65535 },
				secure: { type: "boolean" },
				auth: {
					type: "object",
					additionalProperties: false,
					required: ["user", "pass"],
					properties: { user: variable, pass: variable },
				},
				from: address,
				insecure: { type: "boolean" },
				tls: {
					type: "object",
					additionalProperties: false,
					properties: {
						ca: {
							anyOf: [
								{ type: "string" },
								{ type: "array", items: { type: "string" } },
							],
						},
						servername: { type: "string" },
					},
				},
				name: { type: "string" },
				timeout: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT },
				limits: {
					type: "object",
					additionalProperties: false,
					properties: {
						maxRecipients: { type: "integer", minimum: 1 },
						maxAttachments: { type: "integer", minimum: 1 },
						maxAttachmentBytes: { type: "integer", minimum: 1 },
						maxBodyBytes: { type: "integer", minimum: 1 },
					},
				},
			},
		},
	},
] as const;
