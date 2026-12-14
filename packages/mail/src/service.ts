import { Exception, serviceOf } from "@afora/core";
import { checkedMailOf, DEFAULT_MAIL_LIMITS } from "./checks";
import { InvalidMailOptions, MailTransportFailed } from "./exceptions";
import { messageIdOf, renderMail } from "./mime";
import type {
	CheckedMail,
	MailAddress,
	MailLimits,
	MailMessage,
	MailResult,
	MailService,
} from "./types";

/**
 * The mail service of an application, under the name `"mail"`: a use case
 * declares it in `dependencies`, and the application gives a service in
 * `services.mail` (`smtpMail(...)`, or `memoryMail()` in a test).
 */
export const Mail = serviceOf<MailService>("mail");

/** What a service's own code gets for one message, after the checks. */
export interface MailDelivery {
	/** The message as checked. */
	readonly mail: CheckedMail;
	/** Its Message-ID, without the angle brackets. */
	readonly id: string;
	/** Who the server delivers to: `to`, `cc` and `bcc`, each address once. */
	readonly envelope: {
		readonly from: string;
		readonly to: readonly string[];
	};
	/** The message as RFC 5322 text, MIME encoded, without `Bcc` (made once, when first asked). */
	raw(): string;
}

/** What {@link mailServiceOf} takes. */
export interface MailServiceSettings {
	/** Names the service in its exceptions: `"smtp"`, `"memory"`. */
	readonly name: string;
	/** The sender of a message that gives none. */
	readonly from?: MailAddress;
	/** The limits of the checks; the defaults for those not given. */
	readonly limits?: Partial<MailLimits>;
	/**
	 * Sends a checked message; gives the provider's id, or nothing to keep
	 * the Message-ID. An error that is not an `Exception` becomes
	 * `MailTransportFailed`.
	 */
	deliver(
		delivery: MailDelivery,
		// biome-ignore lint/suspicious/noConfusingVoidType: a deliver that gives nothing is an async function with no return
	): Promise<{ readonly id?: string } | undefined | void>;
}

/** Throws `InvalidMailOptions` when a limit is not a positive integer. */
export function checkLimits(
	limits: Partial<MailLimits> | undefined,
	source: string,
): void {
	if (limits === undefined) return;
	for (const [key, value] of Object.entries(limits)) {
		if (!(key in DEFAULT_MAIL_LIMITS)) {
			throw new InvalidMailOptions({
				source,
				details: { reason: `limits.${key} is not a limit of a mail service.` },
			});
		}
		if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
			throw new InvalidMailOptions({
				source,
				details: { reason: `limits.${key} must be a positive integer.` },
			});
		}
	}
}

/**
 * A mail service from the code that delivers a message: `send` runs
 * `checkMail` first, so an invalid message throws `InvalidMail` and never
 * reaches `deliver`. `deliver` gets the checked message, its Message-ID,
 * the envelope (with the `bcc` recipients, which are never in the
 * headers) and the raw message. A third-party service is written this way
 * and runs `mailContract`.
 */
export function mailServiceOf(settings: MailServiceSettings): MailService {
	const { name, from, limits } = settings;
	checkLimits(limits, name);
	return Object.freeze({
		async send(message: MailMessage): Promise<MailResult> {
			const mail = checkedMailOf(
				message,
				{
					...(from === undefined ? {} : { from }),
					...(limits === undefined ? {} : { limits }),
				},
				name,
			);
			const id = messageIdOf(mail.from);
			let raw: string | undefined;
			const recipients = [...mail.to, ...mail.cc, ...mail.bcc].map(
				(each) => each.address,
			);
			const delivery: MailDelivery = {
				mail,
				id,
				envelope: {
					from: mail.from.address,
					to: [...new Set(recipients)],
				},
				raw: () => {
					raw ??= renderMail(mail, { id });
					return raw;
				},
			};
			let result: unknown;
			try {
				result = await settings.deliver(delivery);
			} catch (error) {
				if (error instanceof Exception) throw error;
				throw new MailTransportFailed({
					source: name,
					details: {
						service: name,
						reason: error instanceof Error ? error.message : String(error),
					},
					cause: error,
				});
			}
			const given = (result as { readonly id?: unknown } | undefined)?.id;
			return { id: typeof given === "string" && given !== "" ? given : id };
		},
	});
}
