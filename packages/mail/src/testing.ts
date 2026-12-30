/**
 * `@afora/mail/testing`: `memoryMail()`, a mail service in memory for tests,
 * and `mailContract`, the contract test kit every mail service runs.
 */
import type { ServiceFactory, ServiceScope } from "@afora/core";
import { type ContractRunner, serviceContract } from "@afora/core/testing";
import { InvalidMail } from "./exceptions";
import { mailServiceOf } from "./service";
import type {
	CheckedMail,
	MailAddress,
	MailLimits,
	MailMessage,
	MailResult,
	MailService,
} from "./types";

/** A message `memoryMail` kept. */
export interface SentMail {
	/** The id `send` gave. */
	readonly id: string;
	/** The message as checked. */
	readonly mail: CheckedMail;
	/** Who it went to, `bcc` included. */
	readonly envelope: { readonly from: string; readonly to: readonly string[] };
	/** The message as RFC 5322 text, as a server would receive it (no `Bcc`). */
	readonly raw: string;
}

/** What {@link memoryMail} takes. */
export interface MemoryMailOptions {
	/** The sender of a message that gives none. */
	readonly from?: MailAddress;
	/** The limits of the checks. */
	readonly limits?: Partial<MailLimits>;
}

/** The in-memory mail service, with the outbox a test reads. */
export interface MemoryMail extends MailService {
	/** The messages sent, in order. */
	readonly outbox: readonly SentMail[];
	/** Empties the outbox. */
	clear(): void;
}

/**
 * A mail service in memory: `send` runs the same checks as every service
 * and keeps the message in `outbox` instead of sending it. What a test
 * gives a use case as `execute({ mail: memoryMail() })`. Each call gives a
 * new, empty service.
 */
export function memoryMail(options: MemoryMailOptions = {}): MemoryMail {
	let outbox: SentMail[] = [];
	const service = mailServiceOf({
		name: "memory",
		...(options.from === undefined ? {} : { from: options.from }),
		...(options.limits === undefined ? {} : { limits: options.limits }),
		async deliver(delivery) {
			outbox.push(
				Object.freeze({
					id: delivery.id,
					mail: delivery.mail,
					envelope: delivery.envelope,
					raw: delivery.raw(),
				}),
			);
		},
	});
	return Object.freeze({
		send: (message: MailMessage) => service.send(message),
		get outbox() {
			return Object.freeze([...outbox]);
		},
		clear() {
			outbox = [];
		},
	});
}

/** What {@link mailContract} takes besides the runner. */
export interface MailContractSettings<
	Service extends MailService = MailService,
> {
	/** Names the suite: `mail contract (<name>)`. */
	readonly name?: string;
	/** The name of the service catalog entry, when `create` is made by `serviceFactoryOf`. */
	readonly use?: string;
	/** Makes a new service, as an application would bind it. */
	readonly create: ServiceFactory<Service>;
	/** The sender of the kit's messages; `kit@example.com` by default. */
	readonly from?: MailAddress;
	/** The recipient of the kit's messages; `ana@example.com` by default. */
	readonly to?: string;
	/** The recipient limit of the service, when not the default 50. */
	readonly maxRecipients?: number;
	/**
	 * The message as the server received it (RFC 5322 text), for the id
	 * `send` gave, without the trace headers a server adds on top
	 * (`Received`, `Return-Path`, and the `Bcc` some test servers write to
	 * show the envelope). With it, the kit also checks what was delivered: no `Bcc`,
	 * only ASCII, an encoded subject, the attachment. Without it, those
	 * cases are not run.
	 */
	received?(
		service: Service,
		result: MailResult,
	): string | undefined | Promise<string | undefined>;
	/** What `create` gets; environments are loaded as an application loads them by default. */
	readonly scope?: Partial<ServiceScope>;
}

/** A failure of the kit, with a message that says what to do. */
class MailContractFailure extends Error {
	override readonly name = "MailContractFailure";
}

const fail = (where: string, message: string): never => {
	throw new MailContractFailure(`"${where}": ${message}`);
};

const nameOf = (error: unknown) =>
	error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** Awaits `run` and checks it throws `InvalidMail`. */
async function refused(
	expect: ContractRunner["expect"],
	where: string,
	run: () => unknown,
): Promise<void> {
	try {
		await run();
	} catch (error) {
		// Told to the runner, so that a case of refusals alone counts as one that asserted.
		if (error instanceof InvalidMail) return void expect(true).toBe(true);
		fail(where, `threw ${nameOf(error)}, not InvalidMail.`);
	}
	fail(
		where,
		"did not throw InvalidMail: run checkMail before sending (mailServiceOf does).",
	);
}

const BREAKS = ["\r\n", "\n", "\r", "\0"] as const;

/**
 * The contract test kit of a mail service, built on `serviceContract` of
 * `@afora/core/testing`, so the shared service checks run too (a new value
 * per call, nothing leaks, errors of the layer `service`). It checks that
 * a valid message gives an id, and that a line break or NUL in the subject,
 * an address, a header or an attachment name, an address the `email`
 * property rejects, a reserved header and too many recipients throw
 * `InvalidMail`. With `received`, it also reads what was delivered: no
 * `Bcc` header nor the `bcc` address, only ASCII, an encoded subject and
 * the attachment in base64.
 *
 * `factory` is the factory alone, or the settings with `received` and the
 * rest.
 */
export function mailContract<Service extends MailService>(
	runner: ContractRunner,
	factory: ServiceFactory<Service> | MailContractSettings<Service>,
): void {
	const settings: MailContractSettings<Service> =
		typeof factory === "function" ? { create: factory } : factory;
	const from = settings.from ?? "kit@example.com";
	const to = settings.to ?? "ana@example.com";
	const base: MailMessage = {
		from,
		to,
		subject: "Contract kit",
		text: "A message of the mail contract kit.",
	};
	const [local, domain] = to.split("@") as [string, string];
	const another = (tag: string) => `${local}+${tag}@${domain}`;

	type Case = {
		readonly name: string;
		run(service: Service, expect: ContractRunner["expect"]): unknown;
	};
	const cases: Case[] = [
		{
			name: "a valid message gives an id (#330)",
			async run(service, expect) {
				const result = await service.send(base);
				if (typeof result?.id !== "string" || result.id === "") {
					fail("a valid message gives an id", "send gave no id.");
				}
				expect(typeof result.id).toBe("string");
			},
		},
		{
			name: "two messages give two ids (#330)",
			async run(service, expect) {
				const first = await service.send(base);
				const second = await service.send(base);
				if (first.id === second.id) {
					fail("two messages give two ids", "two sends gave the same id.");
				}
				expect(first.id === second.id).toBe(false);
			},
		},
		{
			name: "a line break or NUL in the subject throws InvalidMail (#330)",
			async run(service, expect) {
				for (const brk of BREAKS) {
					await refused(expect, `subject with ${JSON.stringify(brk)}`, () =>
						service.send({
							...base,
							subject: `Hello${brk}Bcc: victim@example.com`,
						}),
					);
				}
			},
		},
		{
			name: "a line break or NUL in an address throws InvalidMail (#330)",
			async run(service, expect) {
				const bad = (brk: string) => `${to}${brk}Bcc: victim@example.com`;
				for (const brk of BREAKS) {
					for (const key of ["from", "to", "cc", "bcc", "replyTo"] as const) {
						await refused(expect, `${key} with ${JSON.stringify(brk)}`, () =>
							service.send({ ...base, [key]: bad(brk) }),
						);
					}
					await refused(
						expect,
						`a display name with ${JSON.stringify(brk)}`,
						() =>
							service.send({
								...base,
								to: { name: `Ana${brk}Bcc: victim@example.com`, address: to },
							}),
					);
				}
			},
		},
		{
			name: "a line break or NUL in a header name or value throws InvalidMail (#330)",
			async run(service, expect) {
				for (const brk of BREAKS) {
					await refused(
						expect,
						`a header value with ${JSON.stringify(brk)}`,
						() =>
							service.send({
								...base,
								headers: { "X-Kit": `one${brk}Bcc: victim@example.com` },
							}),
					);
					await refused(
						expect,
						`a header name with ${JSON.stringify(brk)}`,
						() =>
							service.send({
								...base,
								headers: { [`X-Kit${brk}Bcc`]: "victim@example.com" },
							}),
					);
				}
			},
		},
		{
			name: "a line break or NUL in an attachment name throws InvalidMail (#330)",
			async run(service, expect) {
				for (const brk of BREAKS) {
					await refused(
						expect,
						`an attachment name with ${JSON.stringify(brk)}`,
						() =>
							service.send({
								...base,
								attachments: [
									{
										filename: `a.txt${brk}Content-Type: text/html`,
										content: "x",
									},
								],
							}),
					);
				}
			},
		},
		{
			name: "an address the email property rejects throws InvalidMail (#330)",
			async run(service, expect) {
				for (const address of ["not-an-address", "ana@", "@example.com", ""]) {
					await refused(expect, `to: ${JSON.stringify(address)}`, () =>
						service.send({ ...base, to: address }),
					);
				}
				await refused(expect, "from: not-an-address", () =>
					service.send({ ...base, from: "not-an-address" }),
				);
			},
		},
		{
			name: "a reserved header throws InvalidMail (#330)",
			async run(service, expect) {
				for (const name of [
					"From",
					"bcc",
					"Subject",
					"Content-Type",
					"Message-ID",
				]) {
					await refused(expect, `the header ${name}`, () =>
						service.send({ ...base, headers: { [name]: "x" } }),
					);
				}
			},
		},
		{
			name: "more recipients than the limit throws InvalidMail (#330)",
			async run(service, expect) {
				const limit = settings.maxRecipients ?? 50;
				const many = Array.from({ length: limit + 1 }, (_, index) =>
					another(`r${index}`),
				);
				await refused(expect, `${limit + 1} recipients`, () =>
					service.send({ ...base, to, bcc: many.slice(1) }),
				);
			},
		},
	];

	const { received } = settings;
	if (received !== undefined) {
		const delivered = async (
			where: string,
			service: Service,
			result: MailResult,
		): Promise<string> => {
			const raw = await received(service, result);
			if (typeof raw !== "string" || raw === "") {
				return fail(where, `received gave no message for the id ${result.id}.`);
			}
			return raw;
		};
		cases.push(
			{
				name: "bcc is in no header of the message delivered (#330)",
				async run(service, expect) {
					const where = "bcc is in no header";
					const hidden = another("hidden");
					const result = await service.send({ ...base, bcc: hidden });
					const raw = await delivered(where, service, result);
					const head = raw.split(/\r?\n\r?\n/, 1)[0] ?? "";
					if (/^bcc\s*:/im.test(head))
						fail(where, "the message has a Bcc header.");
					if (raw.toLowerCase().includes(hidden.toLowerCase())) {
						fail(where, "the bcc address is written in the message.");
					}
					expect(/^bcc\s*:/im.test(head)).toBe(false);
				},
			},
			{
				name: "the message delivered is ASCII, with the subject encoded (#330)",
				async run(service, expect) {
					const where = "ASCII with the subject encoded";
					const result = await service.send({
						...base,
						subject: "Olá, ação ✓",
						text: "Até já: ação ✓",
					});
					const raw = await delivered(where, service, result);
					if (/[\u0080-\uffff]/.test(raw)) {
						fail(
							where,
							"the message has bytes outside ASCII: encode the headers (RFC 2047) and the body.",
						);
					}
					if (!/^subject:\s*=\?utf-8\?[bq]\?/im.test(raw)) {
						fail(where, "the subject is not an RFC 2047 encoded word.");
					}
					expect(/[\u0080-\uffff]/.test(raw)).toBe(false);
				},
			},
			{
				name: "an attachment is delivered in base64 (#330)",
				async run(service, expect) {
					const where = "an attachment in base64";
					const result = await service.send({
						...base,
						html: "<p>See the file.</p>",
						attachments: [
							{
								filename: "kit.txt",
								content: "afora mail kit",
								contentType: "text/plain",
							},
						],
					});
					const raw = await delivered(where, service, result);
					if (!raw.includes("kit.txt"))
						fail(where, "the file name is not in the message.");
					if (!raw.includes(btoa("afora mail kit"))) {
						fail(where, "the content is not in the message in base64.");
					}
					expect(raw.includes("kit.txt")).toBe(true);
				},
			},
		);
	}

	serviceContract(runner, {
		name: settings.name === undefined ? "mail" : `mail: ${settings.name}`,
		key: "mail",
		...(settings.use === undefined ? {} : { use: settings.use }),
		create: settings.create,
		cases,
		failure: (service) => service.send({ ...base, to: "not-an-address" }),
		scope: {
			environment: (environment) => environment.load() as never,
			...settings.scope,
		},
	});
}
